import { NextResponse } from 'next/server';
import { getLatestScan } from '@/app/lib/latest-scan';
import { createAdminClient } from '@/app/lib/supabase';
import { hasFeatureAccess } from '@/app/lib/billing';
import { resolveUserPlan } from '@/app/lib/entitlements';
import { addDetails, findingsFromSnapshot, normalizeSecurityRow, sortBySeverity } from '@/app/lib/repo-analysis';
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

        if (!hasFeatureAccess(plan, 'security_scan')) {
            return NextResponse.json({ error: 'Upgrade to PRO for Security Scanning' }, { status: 403 });
        }

        const { owner, repo } = await params;

        const scan = await getLatestScan(supabase, userId, owner, repo);
        if (!scan) return NextResponse.json({ issues: [] });

        const { data: rows, error } = await supabase
            .from('security_issues')
            .select('*')
            .eq('repo_scan_id', scan.scanId)
            .order('severity', { ascending: true });
        if (error) throw new Error(error.message);

        const stored = findingsFromSnapshot(scan.metrics, 'security_issues');
        const issues = rows.length > 0 ? addDetails(rows.map(normalizeSecurityRow), stored) : stored;

        return NextResponse.json({
            issues: await withFixState(supabase, userId, scan, 'security', sortBySeverity(issues)),
            scanId: scan.scanId, scannedBranch: scan.branch, scannedAt: scan.scannedAt, coverage: scan.coverage,
        });
    } catch (error: unknown) {
        const message = error instanceof Error ? error.message : 'Unknown error';
        console.error('Security fetch error:', error);
        return NextResponse.json({ error: message }, { status: 500 });
    }
}
