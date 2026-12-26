import { randomUUID } from 'crypto';
import { NextResponse } from 'next/server';
import { appUrl } from '@/app/lib/app-url';
import { getSessionUser } from '@/app/lib/auth-server';
import { resolveUserPlan } from '@/app/lib/entitlements';
import { CURRENCY, insertPayment } from '@/app/lib/payments';
import { createPayPalOrder } from '@/app/lib/paypal';
import { PLAN_NAMES, PLAN_PRICES, isPaidPlan, planRank } from '@/app/lib/plans';
import { ensureProfile } from '@/app/lib/profile-server';
import { createAdminClient } from '@/app/lib/supabase';

export async function POST(req: Request) {
    try {
        const user = await getSessionUser();
        if (!user) return NextResponse.json({ error: 'Please sign in to choose a plan.' }, { status: 401 });

        const { planKey } = await req.json().catch(() => ({})) as { planKey?: unknown };
        if (!isPaidPlan(planKey)) {
            return NextResponse.json({ error: 'Invalid plan selected' }, { status: 400 });
        }

        const supabase = createAdminClient();
        await ensureProfile(user, supabase);

        const currentPlan = await resolveUserPlan(user.userId, supabase);
        if (planRank(currentPlan) >= planRank(planKey)) {
            return NextResponse.json(
                { error: `Your ${PLAN_NAMES[currentPlan]} plan is already active.`, currentPlan }, { status: 409 }
            );
        }

        const amount = PLAN_PRICES[planKey].toFixed(2);
        const order = await createPayPalOrder({
            intent: 'CAPTURE',
            purchase_units: [{
                reference_id: `plan_${planKey}`,
                custom_id: `${user.userId}:${planKey}`,
                description: `ClarityCode ${PLAN_NAMES[planKey]} plan`,
                amount: { currency_code: CURRENCY, value: amount },
            }],
            application_context: {
                brand_name: 'ClarityCode',
                landing_page: 'BILLING',
                shipping_preference: 'NO_SHIPPING',
                user_action: 'PAY_NOW',
                return_url: `${appUrl(req)}/api/payments/paypal/capture`,
                cancel_url: `${appUrl(req)}/pricing?payment=cancelled`,
            },
        }, randomUUID());

        const approveUrl = order.links?.find(({ rel }) => rel === 'approve' || rel === 'payer-action')?.href;
        if (!order.id) throw new Error('PayPal returned no order ID');

        // Saved before the buyer can pay. If this fails, no payment can start.
        await insertPayment(supabase, {
            orderId: order.id, userId: user.userId, planKey, amount, source: 'checkout',
        });

        return NextResponse.json({ orderId: order.id, approveUrl, planKey });
    } catch (error) {
        console.error('[PAYPAL CREATE ORDER]', error instanceof Error ? error.message : 'Unknown error');
        return NextResponse.json(
            { error: 'We could not start the payment. You have not been charged. Please try again.' }, { status: 503 }
        );
    }
}
