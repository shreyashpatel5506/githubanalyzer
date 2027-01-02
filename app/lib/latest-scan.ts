import type { SupabaseClient } from '@supabase/supabase-js';
import type { ScanCoverage } from './scanner/coverage';

/**
 * The user's newest completed scan of a repository, with its stored details.
 * Older versions could save one repository twice, so every matching row counts.
 * With sameBranchAs, the newest scan of that scan's branch.
 */
export async function getLatestScan(supabase: SupabaseClient, userId: string, owner: string, repo: string, sameBranchAs?: string) {
    const { data: repositories, error: repoError } = await supabase
        .from('repositories').select('id').eq('owner_username', owner).eq('name', repo);
    if (repoError) throw new Error(repoError.message);
    if (repositories.length === 0) return null;

    const completed = (columns: string) => supabase.from('repo_scans').select(columns)
        .in('repo_id', repositories.map(({ id }) => id))
        .eq('requested_by_user_id', userId).eq('status', 'completed');
    let query = completed('id, repo_id, created_at, completed_at, commit_sha');
    if (sameBranchAs) {
        const { data: other, error } = await completed('branch').eq('id', sameBranchAs).maybeSingle<{ branch: string | null }>();
        if (error) throw new Error(error.message);
        if (!other) return null;
        query = other.branch === null ? query.is('branch', null) : query.eq('branch', other.branch);
    }
    const { data: scan, error: scanError } = await query.order('created_at', { ascending: false }).limit(1)
        .maybeSingle<{ id: string; repo_id: string; created_at: string; completed_at: string | null; commit_sha: string | null }>();
    if (scanError) throw new Error(scanError.message);
    if (!scan) return null;

    const { data: snapshot, error: snapshotError } = await supabase
        .from('scan_snapshots').select('metrics, file_tree').eq('repo_scan_id', scan.id)
        .order('created_at', { ascending: false }).limit(1).maybeSingle();
    if (snapshotError) throw new Error(snapshotError.message);

    return {
        scanId: scan.id,
        commitSha: scan.commit_sha,
        repoId: scan.repo_id,
        repoIds: repositories.map(({ id }) => id as string),
        scannedAt: scan.completed_at || scan.created_at,
        metrics: snapshot?.metrics,
        coverage: (snapshot?.file_tree as { coverage?: ScanCoverage } | null)?.coverage ?? null,
        branch: (snapshot?.file_tree as { branch?: string } | null)?.branch || 'main',
    };
}
