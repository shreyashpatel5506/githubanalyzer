-- ============================================================================
-- ClarityCode - Release reviews and the Review Agent
-- Date: 2027-01-02
--
-- Run AFTER 20261226_payment_reliability.sql and BEFORE deploying the matching
-- application code. Safe to run more than once. Changes no price, plan, payment
-- or existing row. Rollback: supabase/rollback/20270102_release_review_rollback.sql
-- ============================================================================

BEGIN;

-- ----------------------------------------------------------------------------
-- 1) Scans: which branch and rules, and what it was compared with
-- ----------------------------------------------------------------------------
ALTER TABLE public.repo_scans ADD COLUMN IF NOT EXISTS branch text;
ALTER TABLE public.repo_scans ADD COLUMN IF NOT EXISTS source text NOT NULL DEFAULT 'manual';
ALTER TABLE public.repo_scans ADD COLUMN IF NOT EXISTS mode text NOT NULL DEFAULT 'full';
ALTER TABLE public.repo_scans ADD COLUMN IF NOT EXISTS rules_version text;
-- The earlier good scan this one was compared with. Empty for a first scan.
ALTER TABLE public.repo_scans ADD COLUMN IF NOT EXISTS base_scan_id uuid REFERENCES public.repo_scans(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS idx_repo_scans_user_repo_created ON public.repo_scans(requested_by_user_id, repo_id, created_at DESC);

-- The last good scan of one branch, for one person. A failed scan never changes it.
CREATE TABLE IF NOT EXISTS public.review_baselines (
  user_id text NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  repo_id uuid NOT NULL REFERENCES public.repositories(id) ON DELETE CASCADE,
  branch text NOT NULL,
  scan_id uuid NOT NULL REFERENCES public.repo_scans(id) ON DELETE CASCADE,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, repo_id, branch)
);

-- ----------------------------------------------------------------------------
-- 2) One row per problem, followed from scan to scan
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.tracked_findings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id text NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  repo_id uuid NOT NULL REFERENCES public.repositories(id) ON DELETE CASCADE,
  branch text NOT NULL,
  type text NOT NULL CHECK (type IN ('bug', 'security', 'code-smell')),
  rule text NOT NULL,
  file_path text NOT NULL,
  line integer,
  -- Hashes of the code and of the lines around it. The code itself is not stored.
  identity text NOT NULL,
  context text NOT NULL,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'not_detected', 'not_checked')),
  first_scan_id uuid REFERENCES public.repo_scans(id) ON DELETE SET NULL,
  last_seen_scan_id uuid REFERENCES public.repo_scans(id) ON DELETE SET NULL,
  last_checked_scan_id uuid REFERENCES public.repo_scans(id) ON DELETE SET NULL,
  -- False when it was already there in the first scan that could see it.
  is_new boolean NOT NULL DEFAULT false,
  feedback text CHECK (feedback IN ('useful', 'not_an_issue')),
  feedback_at timestamptz,
  dismissed_context text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_tracked_findings_scope ON public.tracked_findings(user_id, repo_id, branch, status);

-- ----------------------------------------------------------------------------
-- 3) Pull requests: whose they are, which problem they repair, and what became of them
-- ----------------------------------------------------------------------------
ALTER TABLE public.pull_request_suggestions ADD COLUMN IF NOT EXISTS user_id text REFERENCES public.profiles(id) ON DELETE CASCADE;
ALTER TABLE public.pull_request_suggestions ADD COLUMN IF NOT EXISTS tracked_finding_id uuid REFERENCES public.tracked_findings(id) ON DELETE SET NULL;
ALTER TABLE public.pull_request_suggestions ADD COLUMN IF NOT EXISTS pr_state text CHECK (pr_state IN ('open', 'merged', 'closed'));
ALTER TABLE public.pull_request_suggestions ADD COLUMN IF NOT EXISTS pr_checked_at timestamptz;
ALTER TABLE public.pull_request_suggestions ADD COLUMN IF NOT EXISTS published_at timestamptz;
ALTER TABLE public.pull_request_suggestions ADD COLUMN IF NOT EXISTS merged_at timestamptz;
ALTER TABLE public.pull_request_suggestions ADD COLUMN IF NOT EXISTS merge_sha text;
-- Only a later scan that contains the merge can set this.
ALTER TABLE public.pull_request_suggestions ADD COLUMN IF NOT EXISTS verification text CHECK (verification IN ('verified', 'still_detected', 'unknown'));
ALTER TABLE public.pull_request_suggestions ADD COLUMN IF NOT EXISTS verified_scan_id uuid REFERENCES public.repo_scans(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS idx_pr_suggestions_finding ON public.pull_request_suggestions(tracked_finding_id);
CREATE INDEX IF NOT EXISTS idx_pr_suggestions_user ON public.pull_request_suggestions(user_id, repo_id);

-- ----------------------------------------------------------------------------
-- 4) Saves the result of a scan in one step
-- ----------------------------------------------------------------------------
-- p_expected is the baseline the findings were matched against. Another scan that
-- finished in between makes this fail, and the caller matches again.
CREATE OR REPLACE FUNCTION public.complete_review(
  p_scan_id uuid, p_expected uuid, p_base uuid, p_commit text, p_branch text, p_rules text, p_seen jsonb, p_missing jsonb
) RETURNS text LANGUAGE plpgsql SET search_path = public AS $$
DECLARE
  v_user text; v_repo uuid; v_status text; v_current uuid;
BEGIN
  SELECT requested_by_user_id, repo_id, status INTO v_user, v_repo, v_status FROM repo_scans WHERE id = p_scan_id FOR UPDATE;
  IF NOT FOUND OR v_status NOT IN ('pending', 'processing') THEN RETURN 'closed'; END IF;

  IF v_user IS NOT NULL THEN
    PERFORM pg_advisory_xact_lock(hashtextextended(v_user || ':' || v_repo::text || ':' || p_branch, 0));
    SELECT scan_id INTO v_current FROM review_baselines WHERE user_id = v_user AND repo_id = v_repo AND branch = p_branch;
    IF v_current IS DISTINCT FROM p_expected THEN RETURN 'conflict'; END IF;

    INSERT INTO tracked_findings AS t (id, user_id, repo_id, branch, type, rule, file_path, line, identity, context,
      status, first_scan_id, last_seen_scan_id, last_checked_scan_id, is_new)
    SELECT s.id, v_user, v_repo, p_branch, s.type, s.rule, s.file_path, s.line, s.identity, s.context,
      'open', p_scan_id, p_scan_id, p_scan_id, s.is_new
    FROM jsonb_to_recordset(p_seen) AS s(id uuid, type text, rule text, file_path text, line integer, identity text, context text, is_new boolean)
    ON CONFLICT (id) DO UPDATE SET file_path = EXCLUDED.file_path, line = EXCLUDED.line, context = EXCLUDED.context,
      status = 'open', last_seen_scan_id = p_scan_id, last_checked_scan_id = p_scan_id, updated_at = now(),
      -- The code around a dismissed finding changed, so the person should look again.
      feedback = CASE WHEN t.feedback = 'not_an_issue' AND t.dismissed_context IS DISTINCT FROM EXCLUDED.context THEN NULL ELSE t.feedback END
    WHERE t.user_id = v_user AND t.repo_id = v_repo AND t.branch = p_branch;

    UPDATE tracked_findings t SET status = m.status, updated_at = now(),
      last_checked_scan_id = CASE WHEN m.status = 'not_detected' THEN p_scan_id ELSE t.last_checked_scan_id END
    FROM jsonb_to_recordset(p_missing) AS m(id uuid, status text)
    WHERE t.id = m.id AND t.user_id = v_user AND t.repo_id = v_repo AND t.branch = p_branch;

    INSERT INTO review_baselines (user_id, repo_id, branch, scan_id) VALUES (v_user, v_repo, p_branch, p_scan_id)
    ON CONFLICT (user_id, repo_id, branch) DO UPDATE SET scan_id = EXCLUDED.scan_id, updated_at = now();
  END IF;

  UPDATE repo_scans SET status = 'completed', completed_at = now(), error_message = NULL,
    commit_sha = p_commit, branch = p_branch, rules_version = p_rules, base_scan_id = p_base
  WHERE id = p_scan_id;
  RETURN 'completed';
END $$;

-- ----------------------------------------------------------------------------
-- 5) Review Agent. Nothing runs until a person turns it on for one branch.
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.review_agents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id text NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  repo_id uuid NOT NULL REFERENCES public.repositories(id) ON DELETE CASCADE,
  branch text NOT NULL,
  mode text NOT NULL DEFAULT 'review' CHECK (mode IN ('review', 'prepare')),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'paused', 'disconnected')),
  status_reason text,
  -- The last signed message from GitHub for this repository.
  last_delivery_at timestamptz,
  last_success_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, repo_id)
);
CREATE INDEX IF NOT EXISTS idx_review_agents_repo ON public.review_agents(repo_id, branch) WHERE status = 'active';

CREATE TABLE IF NOT EXISTS public.agent_jobs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  agent_id uuid NOT NULL REFERENCES public.review_agents(id) ON DELETE CASCADE,
  user_id text NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  repo_id uuid NOT NULL REFERENCES public.repositories(id) ON DELETE CASCADE,
  branch text NOT NULL,
  head_sha text NOT NULL,
  status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'running', 'done', 'failed', 'superseded', 'cancelled')),
  attempts integer NOT NULL DEFAULT 0,
  claimed_at timestamptz,
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  last_error text,
  outcome text CHECK (outcome IN ('no_change', 'uncertain', 'existing_pr', 'issue', 'fix_ready')),
  reviewed_sha text,
  scan_id uuid REFERENCES public.repo_scans(id) ON DELETE SET NULL,
  tracked_finding_id uuid REFERENCES public.tracked_findings(id) ON DELETE SET NULL,
  operation_id uuid REFERENCES public.pull_request_suggestions(id) ON DELETE SET NULL,
  note text,
  ai_calls integer NOT NULL DEFAULT 0,
  decision text CHECK (decision IN ('approved', 'dismissed', 'not_an_issue', 'stale')),
  decided_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz,
  -- The same push is reviewed once, however often GitHub reports it.
  UNIQUE (agent_id, head_sha)
);
CREATE INDEX IF NOT EXISTS idx_agent_jobs_open ON public.agent_jobs(next_attempt_at) WHERE status IN ('queued', 'running');
CREATE INDEX IF NOT EXISTS idx_agent_jobs_user ON public.agent_jobs(user_id, created_at DESC);

-- Takes the newest waiting push of one agent. Older waiting pushes are covered by it,
-- because every review compares with the last good scan.
CREATE OR REPLACE FUNCTION public.claim_agent_job(p_agent_id uuid, p_lease_seconds integer, p_max_attempts integer)
RETURNS uuid LANGUAGE plpgsql SET search_path = public AS $$
DECLARE v_status text; v_job uuid;
BEGIN
  SELECT status INTO v_status FROM review_agents WHERE id = p_agent_id FOR UPDATE;
  IF v_status IS DISTINCT FROM 'active' THEN RETURN NULL; END IF;

  -- A job whose server was stopped is tried again, but not for ever.
  UPDATE agent_jobs SET status = CASE WHEN attempts >= p_max_attempts THEN 'failed' ELSE 'queued' END,
    last_error = 'The review was interrupted.', finished_at = CASE WHEN attempts >= p_max_attempts THEN now() END
  WHERE agent_id = p_agent_id AND status = 'running' AND claimed_at < now() - make_interval(secs => p_lease_seconds);
  IF EXISTS (SELECT 1 FROM agent_jobs WHERE agent_id = p_agent_id AND status = 'running') THEN RETURN NULL; END IF;

  SELECT id INTO v_job FROM agent_jobs WHERE agent_id = p_agent_id AND status = 'queued' ORDER BY created_at DESC, id LIMIT 1;
  IF v_job IS NULL THEN RETURN NULL; END IF;
  UPDATE agent_jobs SET status = 'superseded', finished_at = now() WHERE agent_id = p_agent_id AND status = 'queued' AND id <> v_job;
  UPDATE agent_jobs SET status = 'running', attempts = attempts + 1, claimed_at = now()
  WHERE id = v_job AND next_attempt_at <= now() RETURNING id INTO v_job;
  RETURN v_job;
END $$;

-- ----------------------------------------------------------------------------
-- 6) Access: only the server. It decides what a plan may see, so nobody reads these tables directly.
-- ----------------------------------------------------------------------------
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['review_baselines', 'tracked_findings', 'review_agents', 'agent_jobs'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', t || '_select_own', t);
    EXECUTE format('REVOKE ALL ON public.%I FROM PUBLIC, anon, authenticated', t);
    EXECUTE format('GRANT ALL ON public.%I TO service_role', t);
  END LOOP;
END $$;

REVOKE ALL ON FUNCTION public.complete_review(uuid, uuid, uuid, text, text, text, jsonb, jsonb) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.claim_agent_job(uuid, integer, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.complete_review(uuid, uuid, uuid, text, text, text, jsonb, jsonb) TO service_role;
GRANT EXECUTE ON FUNCTION public.claim_agent_job(uuid, integer, integer) TO service_role;

-- ----------------------------------------------------------------------------
-- 7) Measuring the pilot from our own records. Counting samples is off in the app by default.
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.daily_counts (
  day date NOT NULL DEFAULT (now() AT TIME ZONE 'UTC')::date,
  name text NOT NULL,
  count integer NOT NULL DEFAULT 0,
  PRIMARY KEY (day, name)
);
ALTER TABLE public.daily_counts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.daily_counts FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.daily_counts TO service_role;

CREATE OR REPLACE FUNCTION public.count_today(p_name text) RETURNS void LANGUAGE sql SET search_path = public AS $$
  INSERT INTO daily_counts AS d (name, count) VALUES (p_name, 1) ON CONFLICT (day, name) DO UPDATE SET count = d.count + 1;
$$;

-- People who signed up in the period, and how many of them reached each step at any time since. Every person,
-- pull request and payment counts once, so repeated events change nothing.
CREATE OR REPLACE FUNCTION public.pilot_metrics(p_from timestamptz, p_to timestamptz)
RETURNS TABLE (step text, reached bigint, out_of bigint, out_of_what text) LANGUAGE sql STABLE SET search_path = public AS $$
  WITH people AS (SELECT id FROM profiles WHERE created_at >= p_from AND created_at < p_to),
  scans AS (SELECT requested_by_user_id AS id, min(completed_at) AS first_at, count(DISTINCT (repo_id, branch)) AS places FROM repo_scans
    JOIN people ON people.id = requested_by_user_id WHERE status = 'completed' GROUP BY 1),
  returned AS (SELECT DISTINCT s.requested_by_user_id AS id FROM repo_scans s JOIN people ON people.id = s.requested_by_user_id
    WHERE s.status = 'completed' AND s.commit_sha IS NOT NULL GROUP BY s.requested_by_user_id, s.repo_id, s.branch HAVING count(DISTINCT s.commit_sha) > 1),
  useful AS (SELECT DISTINCT user_id AS id FROM tracked_findings JOIN people ON people.id = user_id WHERE feedback = 'useful'),
  fixes AS (SELECT user_id AS id, bool_or(status IN ('draft', 'publishing', 'published')) AS prepared, bool_or(status = 'published') AS opened, bool_or(pr_state = 'merged') AS merged
    FROM pull_request_suggestions JOIN people ON people.id = user_id WHERE tracked_finding_id IS NOT NULL GROUP BY 1),
  paid AS (SELECT user_id AS id, count(DISTINCT order_id) AS times FROM payments JOIN people ON people.id = user_id
    WHERE fulfilled_at IS NOT NULL AND status = 'completed' AND outcome IN ('activated', 'extended') GROUP BY 1)
  SELECT 'sample finished', COALESCE((SELECT sum(count) FROM daily_counts WHERE name = 'sample_finished' AND day >= p_from::date AND day < p_to::date), 0), NULL::bigint, 'browser sessions, not people'
  UNION ALL SELECT 'first scan', (SELECT count(*) FROM scans), (SELECT count(*) FROM people), 'people who signed up'
  UNION ALL SELECT 'useful finding', (SELECT count(*) FROM useful), (SELECT count(*) FROM scans), 'people with a scan'
  UNION ALL SELECT 'fix prepared', (SELECT count(*) FROM fixes WHERE prepared), (SELECT count(*) FROM scans), 'people with a scan'
  UNION ALL SELECT 'fix pull request merged', (SELECT count(*) FROM fixes WHERE merged), (SELECT count(*) FROM fixes WHERE opened), 'people with a fix pull request'
  UNION ALL SELECT 'came back for another revision', (SELECT count(*) FROM returned), (SELECT count(*) FROM scans), 'people with a scan'
  UNION ALL SELECT 'paid', (SELECT count(*) FROM paid), (SELECT count(*) FROM scans), 'people with a scan'
  UNION ALL SELECT 'paid again', (SELECT count(*) FROM paid WHERE times > 1), (SELECT count(*) FROM paid), 'people who paid';
$$;
REVOKE ALL ON FUNCTION public.count_today(text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.pilot_metrics(timestamptz, timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.count_today(text) TO service_role;
GRANT EXECUTE ON FUNCTION public.pilot_metrics(timestamptz, timestamptz) TO service_role;

COMMIT;
