import { NextResponse } from 'next/server';
import { appUrl } from '@/app/lib/app-url';
import { getSessionUser } from '@/app/lib/auth-server';
import { resolveUserPlan } from '@/app/lib/entitlements';
import { captureAndSettle, findPayment, isPayPalId, settleOrder, type Settlement } from '@/app/lib/payments';
import { planRank } from '@/app/lib/plans';
import { createAdminClient } from '@/app/lib/supabase';

/**
 * PayPal's return URL. It changes nothing: the pricing page picks the order up
 * and confirms it with a POST.
 */
export async function GET(req: Request) {
    const orderId = new URL(req.url).searchParams.get('token');
    const query = isPayPalId(orderId) ? `payment=processing&order=${orderId}` : 'payment=missing_token';
    return NextResponse.redirect(`${appUrl(req)}/pricing?${query}`);
}

/**
 * Captures the signed-in user's approved order and activates the plan.
 * Repeating the call is safe and is how the browser checks on a slow payment.
 */
export async function POST(req: Request) {
    let paymentFound = false;
    try {
        const user = await getSessionUser();
        if (!user) return NextResponse.json({ state: 'unauthenticated' }, { status: 401 });

        const { orderId } = await req.json().catch(() => ({})) as { orderId?: unknown };
        if (!isPayPalId(orderId)) return NextResponse.json({ state: 'invalid' }, { status: 400 });

        // Reading our record first means a database outage stops us before charging.
        const supabase = createAdminClient();
        const payment = await findPayment(supabase, orderId);
        if (!payment || payment.user_id !== user.userId) {
            return NextResponse.json({ state: 'not_found' }, { status: 404 });
        }
        paymentFound = true;

        if (payment.status === 'refunded' || payment.status === 'reversed') {
            return NextResponse.json({ state: 'refunded' });
        }
        let result: Settlement;
        if (payment.fulfilled_at) {
            result = { state: 'active', plan: payment.plan_key, outcome: payment.outcome, alreadyDone: true };
        } else if (planRank(await resolveUserPlan(user.userId, supabase)) >= planRank(payment.plan_key)) {
            // Paid in another tab meanwhile. Settle this order if it was charged, but never charge it now.
            result = await settleOrder(supabase, orderId, 'capture');
            if (result.state === 'not_captured') return NextResponse.json({ state: 'already_active' });
        } else {
            result = await captureAndSettle(supabase, orderId);
        }

        if (result.state === 'review') {
            console.error('[PAYPAL CAPTURE] Needs manual review', { orderId, reason: result.reason });
        }
        const status = result.state === 'pending' ? 202 : result.state === 'failed' ? 402 : 200;
        return NextResponse.json(
            result.state === 'active' ? { state: 'active', plan: result.plan } : { state: result.state }, { status }
        );
    } catch (error) {
        console.error('[PAYPAL CAPTURE]', error instanceof Error ? error.message : 'Unknown error');
        // The charge may have gone through, so never report this as a failed payment.
        return NextResponse.json({ state: paymentFound ? 'activation_pending' : 'unavailable' }, { status: 503 });
    }
}
