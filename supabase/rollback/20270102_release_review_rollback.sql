-- Rollback of 20270102_release_review.sql.
-- First redeploy the previous application version, then run this file.
-- It only switches the new features off. Tables and columns stay, because they hold
-- people's feedback and pull request history, and the previous version ignores them.

BEGIN;

UPDATE public.review_agents SET status = 'paused', status_reason = 'rolled_back' WHERE status = 'active';
UPDATE public.agent_jobs SET status = 'cancelled', finished_at = now() WHERE status IN ('queued', 'running');
DROP FUNCTION IF EXISTS public.claim_agent_job(uuid, integer, integer);
DROP FUNCTION IF EXISTS public.complete_review(uuid, uuid, uuid, text, text, text, jsonb, jsonb);
DROP FUNCTION IF EXISTS public.count_today(text);
DROP FUNCTION IF EXISTS public.pilot_metrics(timestamptz, timestamptz);

COMMIT;
