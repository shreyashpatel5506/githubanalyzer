import { NextResponse } from 'next/server';
import { getSessionUser } from '@/app/lib/auth-server';
import { getUsage } from '@/app/lib/billing';
import { getEntitlement } from '@/app/lib/entitlements';
import { PLAN_LIMITS } from '@/app/lib/plans';
import { ensureProfile } from '@/app/lib/profile-server';
import { createAdminClient } from '@/app/lib/supabase';

export async function GET() {
    try {
        const sessionUser = await getSessionUser();
        if (!sessionUser) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

        const { userId } = sessionUser;
        const supabase = createAdminClient();
        const profile = await ensureProfile(sessionUser, supabase);

        const usage = await getUsage(supabase, { user_id: userId });
        const periodStart = new Date();
        periodStart.setUTCDate(1);
        periodStart.setUTCHours(0, 0, 0, 0);

        const [entitlement, profileScans] = await Promise.all([
            getEntitlement(userId, supabase),
            supabase.from('scanned_profiles')
                .select('*', { count: 'exact', head: true })
                .eq('scanned_by_user_id', userId)
                .gte('created_at', periodStart.toISOString()),
        ]);

        const limits = PLAN_LIMITS[entitlement.plan];
        const resetMs = new Date(`${usage.period_end}T00:00:00Z`).getTime() - Date.now();

        return NextResponse.json({
            user: {
                username: profile.full_name || sessionUser.fullName || 'User',
                email: sessionUser.email || profile.email || '',
                avatar: profile.avatar_url || sessionUser.avatarUrl || '/default-avatar.svg',
            },
            plan: entitlement.plan,
            planEndsAt: entitlement.endsAt,
            limits: {
                repo_scan: { used: usage.repo_scans || 0, limit: limits.repo_scan },
                profile_scan: { used: profileScans.count || 0, limit: limits.profile_scan },
                readme_generation: { used: usage.readme_generations || 0, limit: limits.readme_generation },
                pull_requests: { used: usage.pr_creations || 0, limit: limits.pr_publish ? -1 : 0 },
                eslint_analysis: { used: usage.eslint_analyses || 0, limit: limits.eslint_analysis },
                code_smell_scan: { used: usage.code_smell_scans || 0, limit: limits.deep_code_smell_scan },
                bug_detection_usage: { used: usage.bug_detections || 0, limit: limits.deep_code_smell_scan },
                security_scan_usage: { used: usage.security_scans || 0, limit: limits.deep_code_smell_scan },
                bug_detection: limits.bug_detection,
                security_scan: limits.security_scan,
                pr_publish: limits.pr_publish,
            },
            resetInHours: Math.max(0, Math.ceil(resetMs / 3_600_000)),
        }, { headers: { 'Cache-Control': 'no-store' } });
    } catch (error) {
        // No plan in this answer: a failed lookup must not look like the Free plan.
        console.error('Profile fetch error:', error);
        return NextResponse.json({ error: 'We could not load your profile. Please try again.' }, { status: 500 });
    }
}
