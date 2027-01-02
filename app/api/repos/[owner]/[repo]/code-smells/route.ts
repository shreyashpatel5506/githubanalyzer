import { NextResponse } from 'next/server';
import { getLatestScan } from '@/app/lib/latest-scan';
import { createAdminClient } from '@/app/lib/supabase';
import { addDetails, findingsFromSnapshot, normalizeCodeSmellRow, sortBySeverity } from '@/app/lib/repo-analysis';
import { withFixState } from '@/app/lib/fix/findings';
import { getSessionUser } from '@/app/lib/auth-server';

export async function GET(
    req: Request,
    { params }: { params: Promise<{ owner: string; repo: string }> }
) {
    try {
        const sessionUser = await getSessionUser();
        const userId = sessionUser?.userId;
        if (!userId) {
            return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
        }

        const { owner, repo } = await params;
        const supabase = createAdminClient();

        const scan = await getLatestScan(supabase, userId, owner, repo);
        if (!scan) return NextResponse.json({ smells: [] });

        const { data: rows, error } = await supabase
            .from('code_smells')
            .select('*')
            .eq('repo_scan_id', scan.scanId)
            .order('severity', { ascending: true });
        if (error) throw new Error(error.message);

        const stored = findingsFromSnapshot(scan.metrics, 'code_smells');
        const smells = rows.length > 0 ? addDetails(rows.map(normalizeCodeSmellRow), stored) : stored;

        return NextResponse.json({
            smells: await withFixState(supabase, userId, scan, 'code-smell', sortBySeverity(smells)),
            scanId: scan.scanId, scannedBranch: scan.branch, scannedAt: scan.scannedAt, coverage: scan.coverage,
        });
    } catch (error: unknown) {
        const message = error instanceof Error ? error.message : 'Unknown error';
        console.error('Code smells fetch error:', error);
        return NextResponse.json({ error: message }, { status: 500 });
    }
}
