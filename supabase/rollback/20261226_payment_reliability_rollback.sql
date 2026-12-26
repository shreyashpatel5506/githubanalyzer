-- Rollback of 20261226_payment_reliability.sql.
-- First redeploy the previous application version, then run this file.
-- Payments, webhook events and subscription rows are all kept.
-- The permission changes (REVOKE) also stay: they close a hole that let a
-- signed-in user edit their own plan, and the previous version does not need them.

BEGIN;

DROP FUNCTION IF EXISTS public.switch_to_free(text);
DROP FUNCTION IF EXISTS public.revoke_payment(text, text, text, text);
DROP FUNCTION IF EXISTS public.fulfill_payment(text, text, numeric, text, timestamptz, integer, text);
DROP FUNCTION IF EXISTS public.apply_user_plan(text, text, timestamptz, uuid, text, text);
DROP FUNCTION IF EXISTS public.plan_rank(text);
DROP INDEX IF EXISTS public.uq_subscriptions_one_active;

COMMIT;
