import type { SupabaseClient } from '@supabase/supabase-js';
import { hasFeatureAccess } from '../billing';
import { loadPullRequests } from './pull-requests';

export type ActiveRepo = {
    fullName: string; branch: string; href: string; commitSha: string | null; reviewedAt: string;
    newFindings: number; open: number; openPullRequests: number; running: boolean; failed: boolean; next: string;
};

/** Repositories this person reviews, newest first, each with one thing to do next. */
export async function loadActive(supabase: SupabaseClient, userId: string, plan: string): Promise<ActiveRepo[]> {
    const { data: baselines, error } = await supabase.from('review_baselines')
        .select('repo_id, branch, scan_id, updated_at, repositories(full_name, default_branch), repo_scans(commit_sha, completed_at)')
        .eq('user_id', userId).order('updated_at', { ascending: false }).limit(50);
    if (error) throw new Error(error.message);
    if (baselines.length === 0) return [];
    const repoIds = [...new Set(baselines.map(({ repo_id }) => repo_id as string))];
    const [pulls, findings, scans] = await Promise.all([
        loadPullRequests(supabase, userId, repoIds),
        supabase.from('tracked_findings').select('repo_id, branch, type, is_new, first_scan_id, feedback').eq('user_id', userId).eq('status', 'open').in('repo_id', repoIds).limit(10000),
        supabase.from('repo_scans').select('repo_id, branch, status, created_at').eq('requested_by_user_id', userId).in('repo_id', repoIds).order('created_at', { ascending: false }).limit(500),
    ]);
    for (const result of [findings, scans]) if (result.error) throw new Error(result.error.message);
    const ids = new Map(pulls.filter(({ tracked_finding_id }) => tracked_finding_id).map((pull) => [pull.tracked_finding_id!, pull]));
    const { data: owners, error: ownerError } = ids.size > 0
        ? await supabase.from('tracked_findings').select('id, repo_id, branch').in('id', [...ids.keys()].slice(0, 500)) : { data: [], error: null };
    if (ownerError) throw new Error(ownerError.message);

    return baselines.map((row) => {
        const one = <T,>(value: T | T[]) => (Array.isArray(value) ? value[0] : value);
        const repo = one(row.repositories) as { full_name: string; default_branch: string | null };
        const scan = one(row.repo_scans) as { commit_sha: string | null; completed_at: string };
        const standard = repo.default_branch ?? 'main';
        const here = (other: { repo_id: string; branch: string | null }) => other.repo_id === row.repo_id && (other.branch ?? standard) === row.branch;
        const problems = findings.data!.filter((finding) => here(finding) && finding.feedback !== 'not_an_issue' && finding.type !== 'code-smell'
            && hasFeatureAccess(plan, finding.type === 'bug' ? 'bug_detection' : 'security_scan'));
        const mine = owners!.filter(here).map(({ id }) => ids.get(id)!);
        const latest = scans.data!.find(here);
        const open = mine.filter(({ pr_state }) => (pr_state ?? 'open') === 'open').length;
        const unchecked = mine.some(({ pr_state, verification }) => pr_state === 'merged' && (!verification || verification === 'unknown'));
        const fresh = problems.filter(({ is_new, first_scan_id }) => is_new && first_scan_id === row.scan_id).length;
        const running = latest?.status === 'pending' || latest?.status === 'processing';
        const failed = latest?.status === 'failed';
        return {
            fullName: repo.full_name, branch: row.branch, href: `/repos/${repo.full_name}/review${row.branch === standard ? '' : `?branch=${encodeURIComponent(row.branch)}`}`,
            commitSha: scan.commit_sha, reviewedAt: scan.completed_at, newFindings: fresh, open: problems.length, openPullRequests: open, running, failed,
            next: running ? 'Follow the running scan' : failed ? 'Scan again: the last scan failed' : unchecked ? 'Check the merged fix' : fresh > 0 ? `Look at ${fresh} new` : open > 0 ? 'Review the open pull request' : problems.length > 0 ? `Look at ${problems.length} open` : 'Review changes',
        };
    });
}
