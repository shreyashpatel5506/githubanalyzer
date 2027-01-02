import { NextResponse } from 'next/server';
import { appUrl } from '@/app/lib/app-url';
import { hasFeatureAccess } from '@/app/lib/billing';
import { FixError } from '@/app/lib/fix/errors';
import { getOctokitForCurrentUser } from '@/app/lib/github-server';
import { isBranchName, requirePerson, reviewError, type Person } from '@/app/lib/review/access';
import { agentEnabled, agentUsage, decide, healthOf, loadAgent, loadInbox, queue, stopAgent, webhookSecret } from '@/app/lib/review/agent';
import { startAgent } from '@/app/lib/review/start-agent';
import { checkHead, findRepository } from '@/app/lib/review/workspace';

type At = { owner: string; repo: string };
export const maxDuration = 120;

async function describe(req: Request, { supabase, userId, plan }: Person, at: At) {
    const repository = await findRepository(supabase, at.owner, at.repo);
    const agent = repository && await loadAgent(supabase, { user_id: userId, repo_id: repository.id });
    const on = agent && agent.status !== 'disconnected' ? agent : null;
    const jobs = agent ? await supabase.from('agent_jobs').select('id, status, outcome, decision, reviewed_sha, head_sha, note, created_at, finished_at, next_attempt_at')
        .eq('agent_id', agent.id).order('created_at', { ascending: false }).limit(20) : { data: [], error: null };
    if (jobs.error) throw new Error(jobs.error.message);
    // A job whose start was lost is picked up here.
    if (on?.status === 'active' && jobs.data.some(({ status, next_attempt_at }) => status === 'queued' && new Date(next_attempt_at).getTime() <= Date.now())) startAgent(req, on.id);
    return {
        enabled: agentEnabled(), canUse: hasFeatureAccess(plan, 'pr_publish'), defaultBranch: repository?.default_branch ?? 'main',
        agent: on && { branch: on.branch, mode: on.mode, status: on.status, lastDeliveryAt: on.last_delivery_at, lastSuccessAt: on.last_success_at },
        health: healthOf(agent, jobs.data.find(({ status }) => status !== 'superseded' && status !== 'cancelled') ?? null),
        setup: on && { url: `${appUrl(req)}/api/webhooks/github?agent=${on.id}`, secret: webhookSecret(on.id) },
        inbox: on ? await loadInbox(supabase, on, plan) : [],
        history: jobs.data.map(({ id, status, outcome, decision, reviewed_sha, head_sha, note, created_at }) => ({ id, status, outcome, decision, sha: reviewed_sha ?? head_sha, note, at: created_at })),
        usage: await agentUsage(supabase, userId),
    };
}
export type AgentState = Awaited<ReturnType<typeof describe>>;

export async function GET(req: Request, { params }: { params: Promise<At> }) {
    try {
        return NextResponse.json(await describe(req, await requirePerson(), await params), { headers: { 'Cache-Control': 'no-store' } });
    } catch (error) {
        return reviewError(error, 'AGENT');
    }
}

export async function POST(req: Request, { params }: { params: Promise<At> }) {
    try {
        const person = await requirePerson();
        const { supabase, userId, plan } = person;
        const at = await params;
        const body = await req.json().catch(() => ({}));
        if (!agentEnabled()) throw new FixError(403, 'AGENT_OFF', 'The Review Agent is not switched on for this site yet.');
        const repository = await findRepository(supabase, at.owner, at.repo);
        if (!repository) throw new FixError(404, 'NO_REPOSITORY', 'Run a first review of this repository, then set up the agent.');
        const agent = await loadAgent(supabase, { user_id: userId, repo_id: repository.id });

        // Stopping must always work, also without a plan or access.
        if (body.action === 'pause' || body.action === 'disconnect') {
            if (agent) await stopAgent(supabase, agent.id, body.action === 'pause' ? 'paused' : 'disconnected', 'person');
            return NextResponse.json(await describe(req, person, at));
        }
        const github = await getOctokitForCurrentUser();
        if (body.action === 'decide') {
            if (!agent || typeof body.jobId !== 'string') throw new FixError(404, 'NOT_FOUND', 'This item was not found. Reload the page.');
            const result = await decide(supabase, github.ok ? github.octokit : null, agent, plan, { jobId: body.jobId, decision: body.decision, previewId: body.previewId });
            return NextResponse.json({ ...(await describe(req, person, at)), result });
        }

        if (!['activate', 'resume', 'run'].includes(body.action)) throw new FixError(400, 'BAD_ACTION', 'Please choose one of the buttons.');
        if (!hasFeatureAccess(plan, 'pr_publish')) throw new FixError(403, 'PLAN_REQUIRED', 'The Review Agent is part of Pro.');
        if (!github.ok) throw new FixError(401, 'GITHUB_SIGN_IN', 'Please connect GitHub again.');
        const branch = body.action === 'activate' ? body.branch : agent?.branch;
        if (!isBranchName(branch) || branch.startsWith('claritycode/')) throw new FixError(400, 'BAD_BRANCH', 'Please choose a branch.');
        const { data: access } = await github.octokit.rest.repos.get(at).catch(() => ({ data: null }));
        const head = await checkHead(github.octokit, at, branch, null);
        if (!access || !head.sha) throw new FixError(403, 'NO_ACCESS', 'We could not read this branch on GitHub. Check the branch and your access.');

        let active = agent;
        if (body.action === 'activate') {
            const mode = body.mode === 'prepare' ? 'prepare' : 'review';
            // A new branch starts with its own first message and first review.
            const fresh = !agent || agent.branch !== branch || agent.status === 'disconnected';
            const { error } = await supabase.from('review_agents').upsert({
                user_id: userId, repo_id: repository.id, branch, mode, status: 'active', status_reason: null, updated_at: new Date().toISOString(), ...(fresh && { last_delivery_at: null, last_success_at: null }),
            }, { onConflict: 'user_id,repo_id' });
            if (error) throw new Error(error.message);
            active = await loadAgent(supabase, { user_id: userId, repo_id: repository.id });
        } else if (body.action === 'resume' && agent) {
            const { error } = await supabase.from('review_agents').update({ status: 'active', status_reason: null, updated_at: new Date().toISOString() }).eq('id', agent.id);
            if (error) throw new Error(error.message);
        }
        if (!active || (body.action === 'run' && active.status !== 'active')) throw new FixError(409, 'NOT_ACTIVE', 'Turn the agent on first.');
        // All three start a review of the newest revision, which also covers pushes missed while it was off.
        if (!await queue(supabase, active, head.sha)) {
            const { error } = await supabase.from('agent_jobs').update({ status: 'queued', attempts: 0, next_attempt_at: new Date().toISOString(), finished_at: null, last_error: null })
                .eq('agent_id', active.id).eq('head_sha', head.sha).in('status', ['failed', 'cancelled', 'superseded', 'queued']);
            if (error) throw new Error(error.message);
        }
        startAgent(req, active.id);
        return NextResponse.json(await describe(req, person, at));
    } catch (error) {
        return reviewError(error, 'AGENT');
    }
}
