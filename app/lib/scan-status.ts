import type { SupabaseClient } from '@supabase/supabase-js';
import { currentPeriod, giveBack } from './billing';

/** The server allows a scan five minutes. One that is still unfinished after this long was interrupted, so a new one may start. */
export const STALE_SCAN_MS = 6 * 60 * 1000;
const UNFINISHED = ['pending', 'processing'];

/**
 * Marks an unfinished scan as failed and gives its credit back. Only the call
 * that really changes the status gives the credit back, so it happens once.
 */
export async function failScan(supabase: SupabaseClient, scanId: string, message: string): Promise<void> {
    const { data, error } = await supabase.from('repo_scans')
        .update({ status: 'failed', error_message: message })
        .eq('id', scanId).in('status', UNFINISHED)
        .select('requested_by_user_id, created_at, source');
    if (error) throw new Error(`Scan update failed: ${error.message}`);

    for (const scan of data) {
        // Last month's credit is already gone with last month's counter.
        const thisMonth = new Date(scan.created_at) >= new Date(currentPeriod().period_start);
        // Scans of the Review Agent have their own limit and never used one.
        if (scan.requested_by_user_id && thisMonth && scan.source !== 'agent') await giveBack(supabase, scan.requested_by_user_id, 'repo_scans');
    }
}

/** Closes the user's scans whose server was stopped before it could report a failure. */
export async function failStaleScans(supabase: SupabaseClient, userId: string): Promise<void> {
    const { data, error } = await supabase.from('repo_scans').select('id')
        .eq('requested_by_user_id', userId).in('status', UNFINISHED)
        .lt('created_at', new Date(Date.now() - STALE_SCAN_MS).toISOString()).limit(20);
    if (error) throw new Error(error.message);
    for (const { id } of data) await failScan(supabase, id, 'The scan was interrupted. Please run it again.');
}
