import type { SupabaseClient } from '@supabase/supabase-js';
import { hasFeatureAccess } from '../billing';
import { PLAN_PERIOD_DAYS } from '../plans';
import { guideFor } from './rule-guide';
import { PULL_REQUEST_COLUMNS, type FixPullRequest } from './pull-requests';

export type Evidence = { id: string; text: string; href: string; external?: boolean };
export type PeriodReport = {
    from: string; to: string;
    /** Every number is the length of a list, so each one can be opened. */
    revisions: Evidence[]; found: Evidence[]; useful: Evidence[]; opened: Evidence[]; merged: Evidence[]; verified: Evidence[]; gone: Evidence[]; open: Evidence[];
    repositories: Array<{ fullName: string; href: string; lastReview: string; revisions: number; open: number }>;
    unchanged: string[];
    agent: { reviews: number; prepared: number };
};

type Repo = { full_name: string; default_branch: string | null };
const reviewPath = (fullName: string, branch: string, standard: string | null, finding?: string) => {
    const query = new URLSearchParams({ ...(branch !== (standard ?? 'main') && { branch }), ...(finding && { finding }) }).toString();
    return `/repos/${fullName}/review${query && `?${query}`}`;
};

/** What happened since `from`, counted from saved records. The same revision, problem or pull request counts once. */
export async function loadPeriod(supabase: SupabaseClient, userId: string, plan: string, from?: string): Promise<PeriodReport> {
    const to = new Date().toISOString();
    const start = from ?? new Date(Date.now() - PLAN_PERIOD_DAYS * 86_400_000).toISOString();
    const [scans, findings, pulls, jobs] = await Promise.all([
        supabase.from('repo_scans').select('id, repo_id, branch, commit_sha, source, completed_at, repositories(full_name, default_branch)')
            .eq('requested_by_user_id', userId).eq('status', 'completed').gte('completed_at', start).order('completed_at', { ascending: false }).limit(1000),
        supabase.from('tracked_findings').select('id, repo_id, branch, type, rule, file_path, line, status, is_new, feedback, feedback_at, last_checked_scan_id, created_at, repositories(full_name, default_branch)')
            .eq('user_id', userId).order('created_at', { ascending: false }).limit(5000),
        supabase.from('pull_request_suggestions').select(`${PULL_REQUEST_COLUMNS}, repositories(full_name, default_branch)`)
            .eq('user_id', userId).eq('status', 'published').order('created_at', { ascending: false }).limit(1000),
        supabase.from('agent_jobs').select('id, operation_id').eq('user_id', userId).eq('status', 'done').gte('finished_at', start).limit(1000),
    ]);
    for (const { error } of [scans, findings, pulls, jobs]) if (error) throw new Error(error.message);
    if (!scans.data || !findings.data || !pulls.data || !jobs.data) throw new Error('The database gave no answer.');
    const repoOf = (row: { repositories: unknown }) => (Array.isArray(row.repositories) ? row.repositories[0] : row.repositories) as Repo;
    const within = (time: string | null | undefined) => !!time && time >= start;

    const revisions = new Map<string, Evidence>();
    const perRepo = new Map<string, { repo: Repo; branch: string; commits: Set<string>; last: string; scans: number; id: string }>();
    for (const scan of scans.data) {
        const repo = repoOf(scan);
        const branch = scan.branch ?? repo.default_branch ?? 'main';
        const commit = scan.commit_sha ?? scan.id;
        const key = `${scan.repo_id}:${branch}`;
        const entry = perRepo.get(key) ?? { repo, branch, commits: new Set<string>(), last: scan.completed_at, scans: 0, id: scan.repo_id };
        entry.commits.add(commit);
        entry.scans++;
        perRepo.set(key, entry);
        revisions.set(`${key}:${commit}`, { id: scan.id, text: `${repo.full_name} at ${commit.slice(0, 7)} on ${branch}`, href: reviewPath(repo.full_name, branch, repo.default_branch) });
    }

    const visible = findings.data.filter(({ type }) => type === 'code-smell' || hasFeatureAccess(plan, type === 'bug' ? 'bug_detection' : 'security_scan'));
    const scanIds = new Set(scans.data.map(({ id }) => id));
    const asEvidence = (one: (typeof visible)[number]): Evidence => {
        const repo = repoOf(one);
        return { id: one.id, text: `${guideFor(one.rule).title}, ${one.file_path}:${one.line} in ${repo.full_name}`, href: reviewPath(repo.full_name, one.branch, repo.default_branch, one.id) };
    };
    const problems = visible.filter(({ type }) => type !== 'code-smell');
    const pullEvidence = (list: typeof pulls.data) => (list as unknown as FixPullRequest[]).map((pull): Evidence => ({
        id: pull.id, text: pull.summary, href: pull.github_pr_url!, external: true,
    }));
    const fixes = pulls.data.filter(({ tracked_finding_id }) => tracked_finding_id);
    const open = problems.filter(({ status, feedback }) => status === 'open' && feedback !== 'not_an_issue');

    return {
        from: start, to,
        revisions: [...revisions.values()],
        found: problems.filter(({ is_new, created_at }) => is_new && within(created_at)).map(asEvidence),
        useful: visible.filter(({ feedback, feedback_at }) => feedback === 'useful' && within(feedback_at)).map(asEvidence),
        opened: pullEvidence(fixes.filter((pull) => within(pull.published_at ?? pull.created_at))),
        merged: pullEvidence(fixes.filter((pull) => within(pull.merged_at))),
        verified: pullEvidence(fixes.filter((pull) => pull.verification === 'verified' && scanIds.has(pull.verified_scan_id))),
        gone: problems.filter(({ status, last_checked_scan_id }) => status === 'not_detected' && scanIds.has(last_checked_scan_id)).map(asEvidence),
        open: open.map(asEvidence),
        repositories: [...perRepo.values()].map(({ repo, branch, commits, last, id }) => ({
            fullName: repo.full_name, href: reviewPath(repo.full_name, branch, repo.default_branch), lastReview: last, revisions: commits.size,
            open: open.filter((one) => one.repo_id === id && one.branch === branch).length,
        })),
        unchanged: [...perRepo.values()].filter(({ commits, scans: number }) => commits.size === 1 && number > 1).map(({ repo }) => repo.full_name),
        agent: { reviews: jobs.data.length, prepared: jobs.data.filter(({ operation_id }) => operation_id).length },
    };
}
