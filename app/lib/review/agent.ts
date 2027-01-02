import { createHmac } from 'crypto';
import type { Octokit } from 'octokit';
import type { SupabaseClient } from '@supabase/supabase-js';
import { currentPeriod, hasFeatureAccess } from '../billing';
import { resolveUserPlan } from '../entitlements';
import { httpStatus } from '../errors';
import { FixError } from '../fix/errors';
import { prepareFix, publishFix, readPreview, type Preview, type Selection } from '../fix/operations';
import { octokitFor, readGitHubToken } from '../github-server';
import { safeEqual, workerToken } from '../session-token';
import { RULES_VERSION } from '../scanner/scanConfig';
import { describeCoverage } from '../scanner/coverage';
import { loadPullRequests } from './pull-requests';
import { runScan } from './run-scan';
import { loadBaseline, loadReview } from './store';
import { checkHead, describeFindings, type WorkspaceFinding } from './workspace';

/** Longer than the worker may run, so a running review is never started a second time. */
const LEASE_SECONDS = 360;
const MAX_ATTEMPTS = 3;
const RETRY_MINUTES = [1, 10];

export const agentEnabled = () => process.env.REVIEW_AGENT_ENABLED === 'true';
const ceiling = (name: string, standard: number) => { const value = Number(process.env[name]); return Number.isInteger(value) && value >= 0 && process.env[name] ? value : standard; };
export const agentLimits = () => ({ reviews: ceiling('AGENT_MAX_REVIEWS_PER_MONTH', 200), fixes: ceiling('AGENT_MAX_FIXES_PER_MONTH', 30) });

export type Agent = {
    id: string; user_id: string; repo_id: string; branch: string; mode: 'review' | 'prepare'; status: 'active' | 'paused' | 'disconnected'; status_reason: string | null;
    last_delivery_at: string | null; last_success_at: string | null; created_at: string;
};
type Job = {
    id: string; agent_id: string; user_id: string; branch: string; head_sha: string; status: string; attempts: number; outcome: string | null; reviewed_sha: string | null;
    scan_id: string | null; tracked_finding_id: string | null; operation_id: string | null; note: string | null; decision: string | null; created_at: string; finished_at: string | null; last_error: string | null;
};

const must = <T,>({ data, error }: { data: T; error: { message: string } | null }): T => { if (error) throw new Error(error.message); return data; };

/** Each agent has its own webhook secret, so one customer can never send messages for another. It is worked out, not stored. */
export const webhookSecret = (agentId: string) => createHmac('sha256', workerToken()).update(`github-webhook:${agentId}`).digest('hex');
export const validSignature = (agentId: string, body: string, signature: string | null) =>
    safeEqual(signature ?? '', `sha256=${createHmac('sha256', webhookSecret(agentId)).update(body).digest('hex')}`);

export const loadAgent = async (supabase: SupabaseClient, filter: Record<string, string>) =>
    must(await supabase.from('review_agents').select('*').match(filter).maybeSingle()) as Agent | null;

const SHA = /^[0-9a-f]{40}$/;
/** Notes a signed message from GitHub, and adds a job when it is a push to the watched branch. True when there is work. */
export async function receiveDelivery(supabase: SupabaseClient, agent: Agent, event: string, payload: { ref?: unknown; after?: unknown; deleted?: unknown; repository?: { id?: unknown } }): Promise<boolean> {
    const repository = must(await supabase.from('repositories').select('github_repo_id').eq('id', agent.repo_id).single()) as { github_repo_id: string };
    if (String(payload.repository?.id ?? '') !== repository.github_repo_id) return false;
    must(await supabase.from('review_agents').update({ last_delivery_at: new Date().toISOString() }).eq('id', agent.id).select('id'));
    // Our own fix branches are never the watched branch, so they end here too.
    if (event !== 'push' || payload.deleted === true || payload.ref !== `refs/heads/${agent.branch}` || typeof payload.after !== 'string' || !SHA.test(payload.after)) return false;
    if (agent.status !== 'active') return false;
    return queue(supabase, agent, payload.after);
}

/** One job for one revision, however often it is reported. */
export async function queue(supabase: SupabaseClient, agent: Agent, sha: string): Promise<boolean> {
    const { error } = await supabase.from('agent_jobs').insert({ agent_id: agent.id, user_id: agent.user_id, repo_id: agent.repo_id, branch: agent.branch, head_sha: sha });
    if (error && error.code !== '23505') throw new Error(error.message);
    return !error;
}

export async function stopAgent(supabase: SupabaseClient, agentId: string, status: 'paused' | 'disconnected', reason: string): Promise<void> {
    must(await supabase.from('review_agents').update({ status, status_reason: reason, updated_at: new Date().toISOString() }).eq('id', agentId).select('id'));
    must(await supabase.from('agent_jobs').update({ status: 'cancelled', finished_at: new Date().toISOString() }).eq('agent_id', agentId).in('status', ['queued', 'running']).select('id'));
}

async function usedThisMonth(supabase: SupabaseClient, userId: string) {
    const from = currentPeriod().period_start;
    const rows = must(await supabase.from('agent_jobs').select('scan_id, ai_calls').eq('user_id', userId).gte('created_at', from).limit(10000)) as Array<{ scan_id: string | null; ai_calls: number }>;
    return { reviews: rows.filter(({ scan_id }) => scan_id).length, fixes: rows.reduce((sum, { ai_calls }) => sum + ai_calls, 0) };
}

/** A person can pause or disconnect while a review runs. Asked again before every step that costs or saves something. */
class Stopped extends Error {}
async function stillActive(supabase: SupabaseClient, agentId: string, jobId: string) {
    const [agent, job] = await Promise.all([supabase.from('review_agents').select('status').eq('id', agentId).single(), supabase.from('agent_jobs').select('status').eq('id', jobId).single()]);
    if (must(agent)!.status !== 'active' || must(job)!.status !== 'running') throw new Stopped();
}

/** Works through the waiting pushes of one agent. Safe to call at any time and from several places. */
export async function runAgent(supabase: SupabaseClient, agentId: string): Promise<number> {
    if (!agentEnabled()) return 0;
    let done = 0;
    // A push that arrives during a review gets its own turn. The limit keeps one call from running for ever.
    for (; done < 3; done++) {
        const jobId = must(await supabase.rpc('claim_agent_job', { p_agent_id: agentId, p_lease_seconds: LEASE_SECONDS, p_max_attempts: MAX_ATTEMPTS })) as string | null;
        if (!jobId) break;
        const job = must(await supabase.from('agent_jobs').select('*').eq('id', jobId).single()) as Job;
        const finish = async (values: Partial<Job>) => must(await supabase.from('agent_jobs').update({ finished_at: new Date().toISOString(), last_error: null, ...values }).eq('id', jobId).eq('status', 'running').select('id')) as Array<{ id: string }>;
        try {
            const saved = await finish({ status: 'done', ...(await review(supabase, job)) });
            if (saved.length > 0) {
                must(await supabase.from('review_agents').update({ last_success_at: new Date().toISOString() }).eq('id', agentId).select('id'));
                // The new result replaces older ones nobody answered.
                must(await supabase.from('agent_jobs').update({ decision: 'stale', decided_at: new Date().toISOString() }).eq('agent_id', agentId).is('decision', null).in('status', ['done', 'cancelled', 'failed']).neq('id', jobId).select('id'));
            }
        } catch (error) {
            if (error instanceof Stopped) { await finish({ status: 'cancelled' }); break; }
            console.error(`[AGENT] Job ${jobId} failed:`, error instanceof Error ? error.message : 'unknown');
            const again = job.attempts < MAX_ATTEMPTS;
            must(await supabase.from('agent_jobs').update({
                status: again ? 'queued' : 'failed', last_error: 'The review could not be completed.', finished_at: again ? null : new Date().toISOString(),
                next_attempt_at: new Date(Date.now() + (RETRY_MINUTES[job.attempts - 1] ?? 0) * 60_000).toISOString(),
            }).eq('id', jobId).eq('status', 'running').select('id'));
            break;
        }
    }
    return done;
}

async function pauseFor(supabase: SupabaseClient, agentId: string, reason: string): Promise<never> {
    await stopAgent(supabase, agentId, 'paused', reason);
    throw new Stopped();
}

/** Checks the person's plan and access, and returns what is needed to read the repository. */
async function access(supabase: SupabaseClient, agent: Agent) {
    const plan = await resolveUserPlan(agent.user_id, supabase);
    const token = await readGitHubToken(supabase, agent.user_id);
    const { full_name, owner_username: owner, name: repo } = must(await supabase.from('repositories').select('full_name, owner_username, name').eq('id', agent.repo_id).single()) as { full_name: string; owner_username: string; name: string };
    return { plan, octokit: token ? octokitFor(token, agent.user_id) : null, owner, repo, fullName: full_name };
}

async function review(supabase: SupabaseClient, job: Job): Promise<Partial<Job> & { ai_calls?: number }> {
    const agent = (await loadAgent(supabase, { id: job.agent_id }))!;
    const { plan, octokit, owner, repo } = await access(supabase, agent);
    if (!hasFeatureAccess(plan, 'pr_publish')) return pauseFor(supabase, agent.id, 'plan_ended');
    if (!octokit) return pauseFor(supabase, agent.id, 'access_revoked');
    const head = await checkHead(octokit, { owner, repo }, agent.branch, job.head_sha);
    if (head.state === 'denied') return pauseFor(supabase, agent.id, 'access_revoked');
    if (head.state === 'unavailable') throw new Error('GitHub did not answer.');

    const limits = agentLimits();
    const used = await usedThisMonth(supabase, agent.user_id);
    const before = await loadBaseline(supabase, agent.user_id, agent.repo_id, agent.branch);
    // An earlier try may have finished the scan and then been stopped.
    let result = job.scan_id ? await loadReview(supabase, job.scan_id) : null;
    if (!result) {
        if (before?.commitSha === head.sha && before.rulesVersion === RULES_VERSION) return { outcome: 'no_change', reviewed_sha: head.sha!, note: 'This revision was already reviewed.' };
        if (used.reviews >= limits.reviews) return pauseFor(supabase, agent.id, 'budget');
        await stillActive(supabase, agent.id, job.id);
        const scan = must(await supabase.from('repo_scans').insert({
            repo_id: agent.repo_id, requested_by_user_id: agent.user_id, status: 'pending', started_at: new Date().toISOString(), branch: agent.branch, mode: 'changes', source: 'agent',
        }).select('id').single()) as { id: string };
        must(await supabase.from('agent_jobs').update({ scan_id: scan.id }).eq('id', job.id).select('id'));
        const ran = await runScan(supabase, scan.id);
        if (!ran.ok) throw new Error(ran.error);
        result = await loadReview(supabase, scan.id);
        if (!result) throw new Error('The review was not saved.');
    }
    const reviewed = { scan_id: result.scanId, reviewed_sha: result.commitSha! };
    if (!result.baseScanId) return { ...reviewed, outcome: 'no_change', note: 'First review. Later pushes are compared with it.' };

    // Problems from a push nobody answered yet are still waiting, although this scan did not find them first.
    const waiting = must(await supabase.from('agent_jobs').select('tracked_finding_id').eq('agent_id', agent.id).is('decision', null).eq('status', 'done').not('tracked_finding_id', 'is', null)) as Array<{ tracked_finding_id: string }>;
    const carried = new Set(waiting.map(({ tracked_finding_id }) => tracked_finding_id));
    // The same is true for a scan that finished while its job was stopped.
    const lost = must(await supabase.from('agent_jobs').select('scan_id').eq('agent_id', agent.id).is('decision', null).in('status', ['cancelled', 'failed']).not('scan_id', 'is', null).limit(50)) as Array<{ scan_id: string }>;
    if (lost.length > 0) {
        for (const { id } of must(await supabase.from('tracked_findings').select('id').eq('is_new', true).in('first_scan_id', lost.map(({ scan_id }) => scan_id))) as Array<{ id: string }>) carried.add(id);
    }
    const pulls = await loadPullRequests(supabase, agent.user_id, [agent.repo_id]);
    const ids = result.findings.map(({ trackId }) => trackId!);
    const answers = new Map<string, WorkspaceFinding['feedback']>();
    for (let at = 0; at < ids.length; at += 200) {
        for (const { id, feedback } of must(await supabase.from('tracked_findings').select('id, feedback').in('id', ids.slice(at, at + 200))) as Array<{ id: string; feedback: WorkspaceFinding['feedback'] }>) answers.set(id, feedback);
    }
    const candidates = describeFindings(result.findings, answers, pulls)
        .filter((finding) => finding.kind === 'problem' && finding.feedback !== 'not_an_issue' && !finding.unclear && (finding.state === 'new' || carried.has(finding.trackId)));
    const fresh = candidates.filter(({ pullRequest }) => pullRequest?.state !== 'open');
    const sure = fresh.find(({ needsContext, severity }) => !needsContext && severity !== 'low');
    if (!sure) {
        if (fresh.length > 0) return { ...reviewed, outcome: 'uncertain', tracked_finding_id: fresh[0].trackId, note: 'This may be intended, so we prepared no change.' };
        return candidates.length > 0 ? { ...reviewed, outcome: 'existing_pr', tracked_finding_id: candidates[0].trackId, note: 'This problem already has an open pull request.' } : { ...reviewed, outcome: 'no_change' };
    }
    const issue = { ...reviewed, outcome: 'issue', tracked_finding_id: sure.trackId };
    if (agent.mode !== 'prepare') return issue;
    if (sure.manualFix) return { ...issue, note: sure.manualFix };
    if (used.fixes >= limits.fixes) return { ...issue, note: 'This month\'s limit for prepared changes is reached. You can still prepare one yourself.' };
    await stillActive(supabase, agent.id, job.id);
    try {
        // Counted before the call, so a crash cannot make free, endless calls.
        must(await supabase.from('agent_jobs').update({ ai_calls: job.attempts }).eq('id', job.id).select('id'));
        const prepared = await prepareFix(supabase, octokit, { owner, repo, userId: agent.user_id, type: sure.type, scanId: result.scanId, issueId: sure.findingId });
        const operation = prepared.status === 'preview' ? must(await supabase.from('pull_request_suggestions').select('id').eq('user_id', agent.user_id)
            .eq('tracked_finding_id', sure.trackId).eq('status', 'draft').order('created_at', { ascending: false }).limit(1).single()) as { id: string } : null;
        return operation ? { ...issue, outcome: 'fix_ready', operation_id: operation.id } : issue;
    } catch (error) {
        if (!(error instanceof FixError)) console.error(`[AGENT] Job ${job.id} has no change:`, error instanceof Error ? error.message : 'unknown');
        return { ...issue, note: `No change was prepared. ${error instanceof FixError ? error.message : 'Please try again later from the finding.'}` };
    }
}

export type InboxItem = {
    jobId: string; outcome: string; reviewedSha: string | null; finishedAt: string; note: string | null; coverage: string | null;
    /** False when newer code was reviewed since, so this cannot be approved. */
    current: boolean; finding: WorkspaceFinding; preview: Preview | null; prUrl: string | null;
};

/** What waits for an answer. Nothing else is shown, so a quiet week stays quiet. */
export async function loadInbox(supabase: SupabaseClient, agent: Agent, plan: string): Promise<InboxItem[]> {
    if (!hasFeatureAccess(plan, 'pr_publish')) return [];
    const jobs = must(await supabase.from('agent_jobs').select('*').eq('agent_id', agent.id).eq('status', 'done').is('decision', null)
        .not('tracked_finding_id', 'is', null).order('finished_at', { ascending: false }).limit(5)) as Job[];
    const [base, pulls] = await Promise.all([loadBaseline(supabase, agent.user_id, agent.repo_id, agent.branch), loadPullRequests(supabase, agent.user_id, [agent.repo_id])]);
    const items = await Promise.all(jobs.map(async (job): Promise<InboxItem | null> => {
        const result = job.scan_id ? await loadReview(supabase, job.scan_id) : null;
        const finding = result && describeFindings(result.findings, new Map(), pulls).find(({ trackId }) => trackId === job.tracked_finding_id);
        if (!finding) return null;
        const saved = job.operation_id ? await readPreview(supabase, agent.user_id, job.operation_id) : null;
        return {
            jobId: job.id, outcome: job.outcome!, reviewedSha: job.reviewed_sha, finishedAt: job.finished_at!, note: job.note, coverage: result.coverage ? describeCoverage(result.coverage) : null,
            current: base?.scanId === job.scan_id, finding, preview: saved?.status === 'preview' ? saved.preview : null, prUrl: saved?.status === 'published' ? saved.prUrl : finding.pullRequest?.url ?? null,
        };
    }));
    return items.filter((item) => item !== null);
}

/**
 * Answers one item. Approving is the only way the agent's work reaches GitHub, and it is bound to the exact change and
 * revision the person saw: a newer commit, another change or a lost plan stops it.
 */
export async function decide(supabase: SupabaseClient, octokit: Octokit | null, agent: Agent, plan: string, input: { jobId: string; decision: string; previewId?: string }): Promise<{ prUrl?: string; alreadyExisted?: boolean }> {
    const job = must(await supabase.from('agent_jobs').select('*').eq('id', input.jobId).eq('agent_id', agent.id).eq('status', 'done').maybeSingle()) as Job | null;
    if (!job?.tracked_finding_id || !job.scan_id) throw new FixError(404, 'NOT_FOUND', 'This item was not found. Reload the page.');
    const save = async (decision: string) => must(await supabase.from('agent_jobs').update({ decision, decided_at: new Date().toISOString() }).eq('id', job.id).is('decision', null).select('id'));

    if (input.decision === 'not_an_issue') {
        const track = must(await supabase.from('tracked_findings').select('context').eq('id', job.tracked_finding_id).eq('user_id', agent.user_id).single()) as { context: string };
        must(await supabase.from('tracked_findings').update({ feedback: 'not_an_issue', feedback_at: new Date().toISOString(), dismissed_context: track.context }).eq('id', job.tracked_finding_id).eq('user_id', agent.user_id).select('id'));
    }
    if (input.decision === 'dismissed' || input.decision === 'not_an_issue') { await save(input.decision); return {}; }
    if (input.decision !== 'approved') throw new FixError(400, 'BAD_DECISION', 'Please choose one of the buttons.');

    if (!hasFeatureAccess(plan, 'pr_publish')) throw new FixError(403, 'PLAN_REQUIRED', 'Your plan has ended, so no pull request was created.');
    if (agent.status === 'disconnected') throw new FixError(409, 'DISCONNECTED', 'The agent is disconnected, so no pull request was created.');
    if (!octokit) throw new FixError(401, 'GITHUB_SIGN_IN', 'Please connect GitHub again.');
    if (!job.operation_id || !input.previewId) throw new FixError(409, 'REVIEW_FIRST', 'There is no prepared change to approve.');
    if (job.decision && job.decision !== 'approved') throw new FixError(409, 'STALE', 'This item was already answered or is out of date.');
    const { owner, repo } = await access(supabase, agent);
    const saved = await readPreview(supabase, agent.user_id, job.operation_id);
    // A second click after the pull request exists gets the same answer. The branch may have moved on by then.
    if (saved?.status === 'published') { await save('approved'); return { prUrl: saved.prUrl, alreadyExisted: true }; }
    const head = await checkHead(octokit, { owner, repo }, agent.branch, job.reviewed_sha);
    if (head.state === 'denied') throw new FixError(403, 'NO_ACCESS', 'GitHub no longer gives you access to this repository. Nothing was created.');
    if (head.state === 'unavailable') throw new FixError(502, 'GITHUB_DOWN', 'GitHub did not answer. Nothing was created. Please try again.');
    if (head.state === 'changed') {
        await save('stale');
        throw new FixError(409, 'STALE', 'The branch has newer code than the change you looked at, so nothing was created. Run the agent again to review it.');
    }
    const review = (await loadReview(supabase, job.scan_id))!;
    const finding = describeFindings(review.findings, new Map(), []).find(({ trackId }) => trackId === job.tracked_finding_id);
    if (!finding) throw new FixError(404, 'NOT_FOUND', 'This finding is no longer available.');
    const selection: Selection = { owner, repo, userId: agent.user_id, type: finding.type, scanId: job.scan_id, issueId: finding.findingId };
    const published = await publishFix(supabase, octokit, selection, plan, input.previewId);
    await save('approved');
    return { prUrl: published.prUrl, alreadyExisted: published.alreadyExisted };
}

export type Health = { state: 'off' | 'setup' | 'watching' | 'paused' | 'problem'; text: string };
const REASONS: Record<string, string> = {
    person: 'You paused it. Nothing is reviewed until you resume.', plan_ended: 'Your plan ended, so the agent stopped. Get Pro again, then resume.',
    access_revoked: 'GitHub no longer gives us access. Connect GitHub again, then resume.', github_disconnected: 'You disconnected GitHub.',
    budget: 'This month\'s limit for automatic reviews is reached. You can still review by hand.', rolled_back: 'The agent is switched off for now.',
};

/** "Watching" is said only when GitHub has really reached us and the last review worked. */
export function healthOf(agent: Agent | null, last: Pick<Job, 'status' | 'created_at'> | null): Health {
    if (!agent || agent.status === 'disconnected') return { state: 'off', text: 'Off. Nothing is watched.' };
    if (agent.status === 'paused') return { state: 'paused', text: REASONS[agent.status_reason ?? 'person'] ?? REASONS.person };
    if (!agent.last_delivery_at) return { state: 'setup', text: 'Setup required. GitHub has not sent us a message yet, so pushes are not noticed.' };
    if (last?.status === 'failed') return { state: 'problem', text: 'The last automatic review failed. Press Run now to try again.' };
    const waits = last?.status === 'queued' || last?.status === 'running';
    if (waits && Date.now() - new Date(last.created_at).getTime() > 15 * 60_000) return { state: 'problem', text: 'A review is waiting for more than 15 minutes. Press Run now.' };
    if (!agent.last_success_at) return { state: 'setup', text: 'GitHub reaches us. The first review has not finished yet.' };
    return { state: 'watching', text: 'Watching. GitHub reaches us and the last review worked.' };
}

export async function agentUsage(supabase: SupabaseClient, userId: string) {
    return { used: await usedThisMonth(supabase, userId), limits: agentLimits() };
}
