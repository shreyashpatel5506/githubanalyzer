-- ============================================================================
-- ClarityCode - Reliable PayPal payments and entitlements
-- Date: 2026-12-26
--
-- Run AFTER 20260303_complete_saas_setup.sql and BEFORE deploying the matching
-- application code. Safe to run more than once. Drops no table and deletes no row.
-- Rollback steps: DATABASE_MIGRATION_GUIDE.md
-- ============================================================================

BEGIN;

-- ----------------------------------------------------------------------------
-- 1) Payments ledger: one row per PayPal order
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.payments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  provider text NOT NULL DEFAULT 'paypal',
  environment text NOT NULL DEFAULT 'live' CHECK (environment IN ('sandbox', 'live')),
  order_id text NOT NULL,
  capture_id text,
  -- Kept when a profile is deleted, so the financial record survives.
  user_id text REFERENCES public.profiles(id) ON DELETE SET NULL,
  plan_key text NOT NULL CHECK (plan_key IN ('pro', 'pro_plus')),
  expected_amount numeric(12,2) NOT NULL CHECK (expected_amount > 0),
  currency text NOT NULL DEFAULT 'USD',
  status text NOT NULL DEFAULT 'pending' CHECK (status IN (
    'pending', 'approved', 'capture_pending', 'completed', 'failed',
    'partially_refunded', 'refunded', 'reversed', 'review'
  )),
  -- What the completed payment did: activated, extended, or superseded.
  outcome text,
  source text,
  last_error text,
  captured_at timestamptz,
  fulfilled_at timestamptz,
  access_ends_at timestamptz,
  refunded_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (provider, order_id)
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_payments_provider_capture
  ON public.payments(provider, capture_id) WHERE capture_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_payments_user_created
  ON public.payments(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_payments_unfulfilled
  ON public.payments(status, created_at) WHERE fulfilled_at IS NULL;

DROP TRIGGER IF EXISTS trg_payments_set_updated_at ON public.payments;
CREATE TRIGGER trg_payments_set_updated_at
BEFORE UPDATE ON public.payments
FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

ALTER TABLE public.payments ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS payments_select_own ON public.payments;
CREATE POLICY payments_select_own ON public.payments FOR SELECT
USING (auth.uid()::text = user_id);
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.payments FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.payments TO service_role;

-- ----------------------------------------------------------------------------
-- 2) Webhook processing state
-- ----------------------------------------------------------------------------
ALTER TABLE public.webhook_events ADD COLUMN IF NOT EXISTS attempts integer NOT NULL DEFAULT 0;
ALTER TABLE public.webhook_events ADD COLUMN IF NOT EXISTS last_error text;

-- ----------------------------------------------------------------------------
-- 3) Subscriptions: link to the payment, and allow one active row per user
-- ----------------------------------------------------------------------------
ALTER TABLE public.subscriptions ADD COLUMN IF NOT EXISTS payment_id uuid
  REFERENCES public.payments(id) ON DELETE SET NULL;
ALTER TABLE public.subscriptions ADD COLUMN IF NOT EXISTS updated_at timestamptz;

-- The app already reads only the newest active row, so closing older duplicates
-- does not change what any customer can use today. Rows are kept, not deleted.
WITH ranked AS (
  SELECT id, row_number() OVER (PARTITION BY user_id ORDER BY created_at DESC, id DESC) AS rn
  FROM public.subscriptions
  WHERE status IN ('active', 'trialing', 'past_due')
)
UPDATE public.subscriptions s
SET status = 'canceled', ends_at = COALESCE(s.ends_at, now()), updated_at = now()
FROM ranked r
WHERE r.id = s.id AND r.rn > 1;

CREATE UNIQUE INDEX IF NOT EXISTS uq_subscriptions_one_active
  ON public.subscriptions(user_id) WHERE status IN ('active', 'trialing', 'past_due');

-- ----------------------------------------------------------------------------
-- 4) Internal helpers
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.plan_rank(p_plan text)
RETURNS integer LANGUAGE sql IMMUTABLE SET search_path = ''
AS $$ SELECT CASE p_plan WHEN 'pro_plus' THEN 2 WHEN 'pro' THEN 1 ELSE 0 END $$;

-- Writes subscription, profile and history together. Callers hold the user lock.
CREATE OR REPLACE FUNCTION public.apply_user_plan(
  p_user_id text, p_plan text, p_ends_at timestamptz, p_payment_id uuid,
  p_changed_by text, p_reason text
) RETURNS void
LANGUAGE plpgsql SET search_path = ''
AS $$
DECLARE
  v_sub_id uuid;
  v_sub_plan text;
  v_old text;
BEGIN
  SELECT subscription_plan INTO v_old FROM public.profiles WHERE id = p_user_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'PROFILE_NOT_FOUND';
  END IF;

  SELECT id, plan_key INTO v_sub_id, v_sub_plan
  FROM public.subscriptions WHERE user_id = p_user_id
  ORDER BY (status IN ('active', 'trialing', 'past_due')) DESC, created_at DESC
  LIMIT 1 FOR UPDATE;

  IF v_sub_id IS NULL THEN
    INSERT INTO public.subscriptions (user_id, plan_key, status, started_at, ends_at, payment_id, updated_at)
    VALUES (p_user_id, p_plan, 'active', now(), p_ends_at, p_payment_id, now());
  ELSE
    UPDATE public.subscriptions
    SET plan_key = p_plan, status = 'active', started_at = now(),
        ends_at = p_ends_at, payment_id = p_payment_id, updated_at = now()
    WHERE id = v_sub_id;
  END IF;

  UPDATE public.profiles SET subscription_plan = p_plan, updated_at = now() WHERE id = p_user_id;

  INSERT INTO public.plan_change_history (user_id, old_plan_key, new_plan_key, changed_by, reason)
  VALUES (p_user_id, COALESCE(v_sub_plan, v_old), p_plan, p_changed_by, p_reason);
END $$;

-- ----------------------------------------------------------------------------
-- 5) Fulfill a payment that PayPal reports as captured. Idempotent.
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.fulfill_payment(
  p_order_id text, p_capture_id text, p_amount numeric, p_currency text,
  p_captured_at timestamptz, p_period_days integer, p_source text
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_pay public.payments%ROWTYPE;
  v_plan text := 'free';
  v_ends timestamptz;
  v_new_ends timestamptz;
  v_outcome text;
BEGIN
  SELECT * INTO v_pay FROM public.payments
  WHERE provider = 'paypal' AND order_id = p_order_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'PAYMENT_NOT_FOUND'; END IF;
  IF v_pay.user_id IS NULL THEN RAISE EXCEPTION 'PAYMENT_HAS_NO_USER'; END IF;

  IF v_pay.capture_id IS NOT NULL AND v_pay.capture_id <> p_capture_id THEN
    RAISE EXCEPTION 'CAPTURE_MISMATCH';
  END IF;
  -- A late "completed" event must not undo a refund.
  IF v_pay.status IN ('refunded', 'reversed') THEN
    RETURN jsonb_build_object('result', v_pay.status, 'plan', v_pay.plan_key);
  END IF;
  IF v_pay.fulfilled_at IS NOT NULL THEN
    RETURN jsonb_build_object('result', 'already_fulfilled', 'plan', v_pay.plan_key, 'outcome', v_pay.outcome);
  END IF;
  IF p_amount IS DISTINCT FROM v_pay.expected_amount OR p_currency IS DISTINCT FROM v_pay.currency THEN
    RAISE EXCEPTION 'AMOUNT_MISMATCH';
  END IF;

  -- Serializes every plan change for this user, across tabs and webhooks.
  PERFORM pg_advisory_xact_lock(hashtextextended(v_pay.user_id, 0));

  SELECT plan_key, ends_at INTO v_plan, v_ends FROM public.subscriptions
  WHERE user_id = v_pay.user_id AND status IN ('active', 'trialing', 'past_due')
    AND (ends_at IS NULL OR ends_at > now())
  ORDER BY created_at DESC LIMIT 1;
  IF v_plan IS NULL AND NOT EXISTS (SELECT 1 FROM public.subscriptions WHERE user_id = v_pay.user_id) THEN
    -- Accounts older than the subscriptions table keep their plan on the profile.
    SELECT subscription_plan INTO v_plan FROM public.profiles WHERE id = v_pay.user_id;
  END IF;
  v_plan := COALESCE(v_plan, 'free');

  IF p_period_days IS NOT NULL THEN
    v_new_ends := COALESCE(p_captured_at, now()) + make_interval(days => p_period_days);
  END IF;

  IF public.plan_rank(v_pay.plan_key) < public.plan_rank(v_plan) THEN
    v_outcome := 'superseded';
  ELSIF v_pay.plan_key = v_plan THEN
    -- Same plan paid twice: never shorten access, extend it when it has an end.
    v_outcome := 'extended';
    IF v_ends IS NULL THEN
      v_new_ends := NULL;
    ELSIF p_period_days IS NOT NULL THEN
      v_new_ends := v_ends + make_interval(days => p_period_days);
    END IF;
  ELSE
    v_outcome := 'activated';
  END IF;

  UPDATE public.payments
  SET status = CASE WHEN status = 'partially_refunded' THEN status ELSE 'completed' END,
      capture_id = p_capture_id, captured_at = COALESCE(p_captured_at, now()),
      fulfilled_at = now(), access_ends_at = v_new_ends, outcome = v_outcome,
      source = p_source, last_error = NULL
  WHERE id = v_pay.id;

  IF v_outcome <> 'superseded' THEN
    PERFORM public.apply_user_plan(v_pay.user_id, v_pay.plan_key, v_new_ends, v_pay.id,
      'paypal:' || p_source, 'order:' || p_order_id || ' capture:' || p_capture_id);
  END IF;

  RETURN jsonb_build_object('result', 'fulfilled', 'plan', v_pay.plan_key, 'outcome', v_outcome);
END $$;

-- ----------------------------------------------------------------------------
-- 6) Record a refund or reversal. Falls back to another valid paid plan if any.
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.revoke_payment(
  p_order_id text, p_capture_id text, p_status text, p_source text
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_pay public.payments%ROWTYPE;
  v_next public.payments%ROWTYPE;
  v_backs_active boolean;
BEGIN
  IF p_status NOT IN ('refunded', 'reversed', 'partially_refunded') THEN
    RAISE EXCEPTION 'INVALID_STATUS';
  END IF;

  SELECT * INTO v_pay FROM public.payments
  WHERE provider = 'paypal' AND (order_id = p_order_id OR capture_id = p_capture_id)
  ORDER BY (order_id = p_order_id) DESC NULLS LAST LIMIT 1 FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('result', 'not_found'); END IF;
  IF v_pay.status IN ('refunded', 'reversed') THEN
    RETURN jsonb_build_object('result', 'already_' || v_pay.status);
  END IF;

  UPDATE public.payments
  SET status = p_status, capture_id = COALESCE(capture_id, p_capture_id), refunded_at = now()
  WHERE id = v_pay.id;

  -- A partial refund is recorded but keeps access.
  IF p_status = 'partially_refunded' OR v_pay.user_id IS NULL THEN
    RETURN jsonb_build_object('result', p_status, 'access_changed', false);
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended(v_pay.user_id, 0));

  SELECT EXISTS (
    SELECT 1 FROM public.subscriptions
    WHERE user_id = v_pay.user_id AND payment_id = v_pay.id
      AND status IN ('active', 'trialing', 'past_due')
  ) INTO v_backs_active;
  IF NOT v_backs_active THEN
    RETURN jsonb_build_object('result', p_status, 'access_changed', false);
  END IF;

  SELECT * INTO v_next FROM public.payments
  WHERE user_id = v_pay.user_id AND id <> v_pay.id AND fulfilled_at IS NOT NULL
    AND status IN ('completed', 'partially_refunded')
    AND (access_ends_at IS NULL OR access_ends_at > now())
  ORDER BY public.plan_rank(plan_key) DESC, captured_at DESC LIMIT 1;

  IF FOUND THEN
    PERFORM public.apply_user_plan(v_pay.user_id, v_next.plan_key, v_next.access_ends_at, v_next.id,
      'paypal:' || p_source, p_status || ' order:' || v_pay.order_id || ', restored order:' || v_next.order_id);
    RETURN jsonb_build_object('result', p_status, 'access_changed', true, 'plan', v_next.plan_key);
  END IF;

  PERFORM public.apply_user_plan(v_pay.user_id, 'free', NULL, NULL,
    'paypal:' || p_source, p_status || ' order:' || v_pay.order_id);
  RETURN jsonb_build_object('result', p_status, 'access_changed', true, 'plan', 'free');
END $$;

-- ----------------------------------------------------------------------------
-- 7) User-requested switch to Free
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.switch_to_free(p_user_id text)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended(p_user_id, 0));
  PERFORM public.apply_user_plan(p_user_id, 'free', NULL, NULL, 'user', 'switched to free');
END $$;

-- ----------------------------------------------------------------------------
-- 8) Permissions: only the server (service role) may change plans or usage.
--    Without this, a signed-in user could edit their own
--    profiles.subscription_plan through the public Supabase API.
-- ----------------------------------------------------------------------------
REVOKE ALL ON FUNCTION public.apply_user_plan(text, text, timestamptz, uuid, text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.fulfill_payment(text, text, numeric, text, timestamptz, integer, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.revoke_payment(text, text, text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.switch_to_free(text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.increment_usage(uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fulfill_payment(text, text, numeric, text, timestamptz, integer, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.revoke_payment(text, text, text, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.switch_to_free(text) TO service_role;
GRANT EXECUTE ON FUNCTION public.increment_usage(uuid, text) TO service_role;

REVOKE INSERT, UPDATE, DELETE ON public.profiles FROM anon, authenticated;
REVOKE INSERT, UPDATE, DELETE ON public.subscriptions FROM anon, authenticated;
REVOKE INSERT, UPDATE, DELETE ON public.usage_meters FROM anon, authenticated;

COMMIT;
