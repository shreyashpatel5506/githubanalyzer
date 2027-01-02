import type { Octokit } from 'octokit';
import type { SupabaseClient } from '@supabase/supabase-js';
import { httpStatus } from '../errors';

export type FixPullRequest = {
    id: string; status: string; summary: string; github_pr_url: string | null; tracked_finding_id: string | null; branch_name: string;
    pr_state: 'open' | 'merged' | 'closed' | null; verification: 'verified' | 'still_detected' | 'unknown' | null;
    merge_sha: string | null; merged_at: string | null; published_at: string | null; pr_checked_at: string | null; verified_scan_id: string | null; created_at: string;
};
export const PULL_REQUEST_COLUMNS = 'id, status, summary, github_pr_url, tracked_finding_id, branch_name, pr_state, verification, merge_sha, merged_at, published_at, pr_checked_at, verified_scan_id, created_at';

/** True when nothing more can happen with this pull request, so the same problem may get another one. */
export const isFinished = ({ pr_state, verification }: Pick<FixPullRequest, 'pr_state' | 'verification'>) =>
    pr_state === 'closed' || (pr_state === 'merged' && verification === 'still_detected');

export async function loadPullRequests(supabase: SupabaseClient, userId: string, repoIds: string[]): Promise<FixPullRequest[]> {
    const { data, error } = await supabase.from('pull_request_suggestions').select(PULL_REQUEST_COLUMNS)
        .eq('user_id', userId).in('repo_id', repoIds).eq('status', 'published').order('created_at', { ascending: true });
    if (error) throw new Error(error.message);
    return data as FixPullRequest[];
}

type At = { userId: string; repoId: string; owner: string; repo: string };

/**
 * Asks GitHub what became of the pull requests, and checks merged ones against a scan. "Verified" needs a scan
 * that contains the merge, used the same rules, read the file and no longer finds the problem.
 */
export async function refreshPullRequests(supabase: SupabaseClient, octokit: Octokit, { userId, repoId, owner, repo }: At): Promise<void> {
    const save = async (id: string, values: Partial<FixPullRequest>) => {
        const { error } = await supabase.from('pull_request_suggestions').update(values).eq('id', id);
        if (error) throw new Error(error.message);
    };
    const pulls = (await loadPullRequests(supabase, userId, [repoId])).filter((pull) => pull.tracked_finding_id);

    for (const pull of pulls) {
        if (pull.pr_state === 'merged' || pull.pr_state === 'closed') continue;
        const number = Number(pull.github_pr_url?.match(/\/pull\/(\d+)$/)?.[1]);
        if (!number) continue;
        try {
            const { data } = await octokit.rest.pulls.get({ owner, repo, pull_number: number });
            pull.pr_state = data.merged_at ? 'merged' : data.state === 'open' ? 'open' : 'closed';
            pull.merge_sha = data.merged_at ? data.merge_commit_sha : null;
            await save(pull.id, { pr_state: pull.pr_state, merge_sha: pull.merge_sha, merged_at: data.merged_at, pr_checked_at: new Date().toISOString() });
        } catch (error) {
            // The state stays as it was. A pull request we cannot see is not called closed.
            if (![403, 404].includes(httpStatus(error) ?? 0)) throw error;
        }
    }

    for (const pull of pulls) {
        if (pull.pr_state !== 'merged' || !pull.merge_sha || (pull.verification && pull.verification !== 'unknown')) continue;
        const { data: finding, error } = await supabase.from('tracked_findings').select('status, last_seen_scan_id, last_checked_scan_id').eq('id', pull.tracked_finding_id!).maybeSingle();
        if (error) throw new Error(error.message);
        // The scan that gave the finding its present status.
        const scanId = finding?.status === 'open' ? finding.last_seen_scan_id : finding?.last_checked_scan_id;
        if (!finding || !scanId) continue;
        const { data: scan, error: scanError } = await supabase.from('repo_scans').select('commit_sha').eq('id', scanId).maybeSingle();
        if (scanError) throw new Error(scanError.message);
        if (!scan?.commit_sha) continue;
        if (pull.merge_sha !== scan.commit_sha) {
            const { data } = await octokit.rest.repos.compareCommitsWithBasehead({ owner, repo, basehead: `${pull.merge_sha}...${scan.commit_sha}`, per_page: 1 });
            // The scanned revision does not have the merge yet.
            if (data.status !== 'ahead') continue;
        }
        const verification = finding.status === 'open' ? 'still_detected' as const : finding.status === 'not_detected' ? 'verified' as const : 'unknown' as const;
        await save(pull.id, { verification, verified_scan_id: verification === 'unknown' ? null : scanId });
    }
}
