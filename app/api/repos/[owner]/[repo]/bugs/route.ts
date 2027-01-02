import { NextResponse } from 'next/server';
import { getLatestScan } from '@/app/lib/latest-scan';
import { createAdminClient } from '@/app/lib/supabase';
import { hasFeatureAccess } from '@/app/lib/billing';
import { resolveUserPlan } from '@/app/lib/entitlements';
import { addDetails, findingsFromSnapshot, normalizeBugRow, sortBySeverity } from '@/app/lib/repo-analysis';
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

        const supabase = createAdminClient();

        const plan = await resolveUserPlan(userId, supabase);

        if (!hasFeatureAccess(plan, 'bug_detection')) {
            return NextResponse.json({ error: 'Upgrade to PRO for Bug Detection' }, { status: 403 });
        }

        const { owner, repo } = await params;

        const scan = await getLatestScan(supabase, userId, owner, repo);
        if (!scan) return NextResponse.json({ bugs: [] });

        const { data: rows, error } = await supabase
            .from('bugs')
            .select('*')
            .eq('repo_scan_id', scan.scanId)
            .order('confidence_score', { ascending: false });
        if (error) throw new Error(error.message);

        const stored = findingsFromSnapshot(scan.metrics, 'bugs');
        const bugs = rows.length > 0 ? addDetails(rows.map(normalizeBugRow), stored) : stored;

        return NextResponse.json({
            bugs: await withFixState(supabase, userId, scan, 'bug', sortBySeverity(bugs)),
            scanId: scan.scanId, scannedBranch: scan.branch, scannedAt: scan.scannedAt, coverage: scan.coverage,
        });
    } catch (error: unknown) {
        const message = error instanceof Error ? error.message : 'Unknown error';
        console.error('Bugs fetch error:', error);
        return NextResponse.json({ error: message }, { status: 500 });
    }
}
