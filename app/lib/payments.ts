import type { SupabaseClient } from '@supabase/supabase-js';
import {
    PayPalError, capturePayPalOrder, getPayPalEnvironment, getPayPalOrder,
    type PayPalCapture, type PayPalOrder,
} from './paypal';
import { PLAN_PERIOD_DAYS, PLAN_PRICES, isPaidPlan, type PaidPlanKey } from './plans';

/**
 * The only code that turns a PayPal payment into a paid plan. The browser
 * capture, the webhook and the recovery script all go through settleOrder().
 */

export const CURRENCY = 'USD';

export type PaymentRow = {
    id: string;
    order_id: string;
    capture_id: string | null;
    user_id: string | null;
    plan_key: PaidPlanKey;
    expected_amount: number | string;
    currency: string;
    status: string;
    environment: string;
    fulfilled_at: string | null;
    outcome: string | null;
};

export type Settlement =
    | { state: 'active'; plan: PaidPlanKey; outcome: string | null; alreadyDone: boolean }
    | { state: 'not_captured' }
    | { state: 'pending'; reason?: string }
    | { state: 'failed'; reason?: string }
    | { state: 'refunded' }
    | { state: 'review'; reason: string };

/** Accepts only the shape of a PayPal ID, so it is safe inside a URL or filter. */
export function isPayPalId(value: unknown): value is string {
    return typeof value === 'string' && /^[A-Z0-9]{10,36}$/.test(value);
}

/** Stored in the PayPal order, so a payment keeps the terms it was sold with. */
export function orderReference(planKey: PaidPlanKey): string {
    return `plan_${planKey}_${PLAN_PERIOD_DAYS}d`;
}

/**
 * Days of access this order was sold with. Orders from before the 30-day plans
 * say only "plan_pro": those customers bought access without an end date.
 */
export function periodDaysOf(order: PayPalOrder): number | null {
    const days = order.purchase_units?.[0]?.reference_id?.match(/_(\d{1,4})d$/)?.[1];
    return days ? Number(days) : null;
}

export function getCapture(order: PayPalOrder): PayPalCapture | null {
    const captures = order.purchase_units?.[0]?.payments?.captures || [];
    // A declined attempt can precede the successful one.
    return captures.find(({ status }) => status !== 'DECLINED' && status !== 'FAILED') || captures.at(-1) || null;
}

/** PayPal returns custom_id on the capture, on the purchase unit, or on both. */
export function getOwner(order: PayPalOrder): { userId: string; planKey: PaidPlanKey } | null {
    const customId = getCapture(order)?.custom_id || order.purchase_units?.[0]?.custom_id;
    if (!customId) return null;
    const split = customId.lastIndexOf(':');
    const userId = customId.slice(0, split);
    const planKey = customId.slice(split + 1);
    return split > 0 && isPaidPlan(planKey) ? { userId, planKey } : null;
}

/** Whole cents, or null when the value is not a plain money string. */
export function toCents(value: unknown): number | null {
    const text = String(value ?? '');
    return /^\d+(\.\d{1,2})?$/.test(text) ? Math.round(Number(text) * 100) : null;
}

export async function findPayment(supabase: SupabaseClient, orderId: string): Promise<PaymentRow | null> {
    const { data, error } = await supabase
        .from('payments').select('*').eq('provider', 'paypal').eq('order_id', orderId).maybeSingle();
    if (error) throw new Error(`Payment read failed: ${error.message}`);
    return data as PaymentRow | null;
}

export async function insertPayment(
    supabase: SupabaseClient,
    input: { orderId: string; userId: string; planKey: PaidPlanKey; amount: string; source: string }
): Promise<void> {
    const { error } = await supabase.from('payments').insert({
        provider: 'paypal',
        environment: getPayPalEnvironment(),
        order_id: input.orderId,
        user_id: input.userId,
        plan_key: input.planKey,
        expected_amount: input.amount,
        currency: CURRENCY,
        source: input.source,
    });
    // 23505: a parallel webhook or tab already recorded this order.
    if (error && error.code !== '23505') throw new Error(`Payment record failed: ${error.message}`);
}

/** Updates progress on an order. Finished payments are never moved backwards. */
export async function markPayment(
    supabase: SupabaseClient, orderId: string, status: string, lastError: string | null = null
): Promise<void> {
    const { error } = await supabase
        .from('payments')
        .update({ status, last_error: lastError })
        .eq('provider', 'paypal').eq('order_id', orderId)
        .is('fulfilled_at', null)
        .in('status', ['pending', 'approved', 'capture_pending', 'failed', 'review']);
    if (error) throw new Error(`Payment update failed: ${error.message}`);
}

export async function revokePayment(
    supabase: SupabaseClient,
    input: { orderId: string | null; captureId: string; status: 'refunded' | 'reversed' | 'partially_refunded'; source: string }
): Promise<{ result: string; access_changed?: boolean; plan?: string }> {
    const { data, error } = await supabase.rpc('revoke_payment', {
        p_order_id: input.orderId, p_capture_id: input.captureId, p_status: input.status, p_source: input.source,
    });
    if (error) throw new Error(`Refund processing failed: ${error.message}`);
    return data;
}

/** Everything that must hold before a captured order may unlock a plan. */
export function checkCapturedOrder(order: PayPalOrder, payment: PaymentRow): string | null {
    const capture = getCapture(order);
    if (!capture?.id) return 'capture_missing';
    if (order.id !== payment.order_id) return 'order_mismatch';

    const merchantId = process.env.PAYPAL_MERCHANT_ID?.trim();
    if (merchantId && order.purchase_units?.[0]?.payee?.merchant_id !== merchantId) return 'merchant_mismatch';
    if (payment.environment !== getPayPalEnvironment()) return 'environment_mismatch';

    if (capture.amount?.currency_code !== payment.currency) return 'currency_mismatch';
    const paid = toCents(capture.amount?.value);
    if (paid === null || paid !== toCents(Number(payment.expected_amount).toFixed(2))) return 'amount_mismatch';

    const owner = getOwner(order);
    if (!payment.user_id || !owner) return 'owner_unknown';
    if (owner.userId !== payment.user_id) return 'owner_mismatch';
    if (owner.planKey !== payment.plan_key) return 'plan_mismatch';
    return null;
}

/**
 * Orders created before the payments table existed have no local record. The
 * owner then comes from custom_id, which our server wrote when it created the
 * order and which is read back from PayPal, never from the browser.
 */
async function adoptOrder(supabase: SupabaseClient, order: PayPalOrder, source: string): Promise<PaymentRow | null> {
    const owner = getOwner(order);
    if (!order.id || !owner) return null;
    const { data: profile, error } = await supabase
        .from('profiles').select('id').eq('id', owner.userId).maybeSingle();
    if (error) throw new Error(`Profile read failed: ${error.message}`);
    if (!profile) return null;

    await insertPayment(supabase, {
        orderId: order.id, userId: owner.userId, planKey: owner.planKey,
        amount: PLAN_PRICES[owner.planKey].toFixed(2), source,
    });
    return findPayment(supabase, order.id);
}

/**
 * Reads the order from PayPal and applies its real state. Safe to repeat and to
 * run at the same time from the browser and the webhook.
 */
export async function settleOrder(supabase: SupabaseClient, orderId: string, source: string): Promise<Settlement> {
    const order = await getPayPalOrder(orderId);
    const capture = getCapture(order);
    if (!capture) return { state: 'not_captured' };

    const payment = await findPayment(supabase, orderId) || await adoptOrder(supabase, order, source);
    if (!payment) return { state: 'review', reason: 'owner_unknown' };

    switch (capture.status) {
        case 'PENDING':
            await markPayment(supabase, orderId, 'capture_pending', capture.status_details?.reason || null);
            return { state: 'pending', reason: capture.status_details?.reason };
        case 'DECLINED':
        case 'FAILED':
            await markPayment(supabase, orderId, 'failed', capture.status);
            return { state: 'failed', reason: capture.status };
        case 'REFUNDED':
            await revokePayment(supabase, { orderId, captureId: capture.id!, status: 'refunded', source });
            return { state: 'refunded' };
        case 'COMPLETED':
        case 'PARTIALLY_REFUNDED':
            break;
        default:
            return { state: 'pending', reason: capture.status };
    }

    const problem = checkCapturedOrder(order, payment);
    if (problem) {
        await markPayment(supabase, orderId, 'review', problem);
        return { state: 'review', reason: problem };
    }

    const { data, error } = await supabase.rpc('fulfill_payment', {
        p_order_id: orderId,
        p_capture_id: capture.id,
        p_amount: capture.amount!.value,
        p_currency: capture.amount!.currency_code,
        p_captured_at: capture.create_time || null,
        p_period_days: periodDaysOf(order),
        p_source: source,
    });
    if (error) throw new Error(`Plan activation failed: ${error.message}`);
    if (data.result === 'refunded' || data.result === 'reversed') return { state: 'refunded' };
    return {
        state: 'active', plan: payment.plan_key,
        outcome: data.outcome, alreadyDone: data.result === 'already_fulfilled',
    };
}

/** Captures an approved order, then settles it from PayPal's own record. */
export async function captureAndSettle(supabase: SupabaseClient, orderId: string): Promise<Settlement> {
    try {
        await capturePayPalOrder(orderId);
    } catch (error) {
        if (!(error instanceof PayPalError)) throw error;
        if (error.issue === 'INSTRUMENT_DECLINED' || error.issue === 'PAYER_ACTION_REQUIRED') {
            await markPayment(supabase, orderId, 'failed', error.issue);
            return { state: 'failed', reason: error.issue };
        }
        // Already captured, or the answer was lost: PayPal's record decides below.
        const outcomeKnown = error.issue !== 'ORDER_ALREADY_CAPTURED' && !error.retryable;
        if (outcomeKnown) {
            if (error.issue === 'ORDER_NOT_APPROVED') return { state: 'not_captured' };
            throw error;
        }
    }
    return settleOrder(supabase, orderId, 'capture');
}
