import { NextResponse } from 'next/server';
import { getSessionUser } from '@/app/lib/auth-server';
import { switchToFree } from '@/app/lib/entitlements';
import { isPlanKey } from '@/app/lib/plans';
import { ensureProfile } from '@/app/lib/profile-server';
import { createAdminClient } from '@/app/lib/supabase';

/** Moves the signed-in user to the Free plan. Paid plans go through PayPal. */
export async function POST(req: Request) {
    try {
        const user = await getSessionUser();
        if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

        const { planKey } = await req.json().catch(() => ({})) as { planKey?: unknown };
        if (!isPlanKey(planKey)) return NextResponse.json({ error: 'Invalid plan selected' }, { status: 400 });
        if (planKey !== 'free') {
            return NextResponse.json({ error: 'Paid plans are activated by a PayPal payment.' }, { status: 400 });
        }

        const supabase = createAdminClient();
        await ensureProfile(user, supabase);
        await switchToFree(user.userId, supabase);
        return NextResponse.json({ success: true, planKey, message: 'You are now on the Free plan.' });
    } catch (error) {
        console.error('[PLAN SWITCH]', error);
        return NextResponse.json({ error: 'We could not change your plan. Please try again.' }, { status: 500 });
    }
}
