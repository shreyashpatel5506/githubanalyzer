import type { SupabaseClient } from '@supabase/supabase-js';

/**
 * The user's newest completed scan of a repository, with its stored details.
 * Older versions could save one repository twice, so every matching row counts.
 */
export async function getLatestScan(supabase: SupabaseClient, userId: string, owner: string, repo: string) {
    const { data: repositories, error: repoError } = await supabase
        .from('repositories').select('id').eq('owner_username', owner).eq('name', repo);
    if (repoError) throw new Error(repoError.message);
    if (repositories.length === 0) return null;

    const { data: scan, error: scanError } = await supabase
        .from('repo_scans').select('id, created_at, completed_at')
        .in('repo_id', repositories.map(({ id }) => id))
        .eq('requested_by_user_id', userId).eq('status', 'completed')
        .order('created_at', { ascending: false }).limit(1).maybeSingle();
    if (scanError) throw new Error(scanError.message);
    if (!scan) return null;

    const { data: snapshot, error: snapshotError } = await supabase
        .from('scan_snapshots').select('metrics, file_tree').eq('repo_scan_id', scan.id)
        .order('created_at', { ascending: false }).limit(1).maybeSingle();
    if (snapshotError) throw new Error(snapshotError.message);

    return {
        scanId: scan.id as string,
        scannedAt: (scan.completed_at || scan.created_at) as string,
        metrics: snapshot?.metrics,
        branch: (snapshot?.file_tree as { branch?: string } | null)?.branch || 'main',
    };
}
