import type { SupabaseClient } from '@supabase/supabase-js';
import { getEntitlement } from './entitlements';
import {
    CURRENCY, checkCapturedOrder, findPayment, getCapture, getOwner, insertPayment,
    isPayPalId, settleOrder, toCents, type PaymentRow, type Settlement,
} from './payments';
import { PayPalError, getPayPalCapture, getPayPalEnvironment, getPayPalOrder, orderIdOfCapture } from './paypal';
import { PLAN_PRICES, type PlanKey } from './plans';

export type ReconcileReport = {
    orderId: string | null;
    captureId: string | null;
    captureStatus: string | null;
    paid: string | null;
    userId: string | null;
    paidPlan: string | null;
    currentPlan: PlanKey | null;
    localStatus: string | null;
    action: 'activate' | 'nothing_to_do' | 'record_refund' | 'manual_review' | 'wait';
    reason: string;
    applied: boolean;
    result?: Settlement;
};

const isMissing = (error: unknown) => error instanceof PayPalError && error.status === 404;

async function findOrderId(id: string): Promise<string | null> {
    try {
        return (await getPayPalOrder(id)).id || null;
    } catch (error) {
        if (!isMissing(error)) throw error;
    }
    return orderIdOfCapture(await getPayPalCapture(id));
}

/**
 * Checks one PayPal payment against our records, by order ID or capture ID.
 * Writes nothing unless apply is set. The owner is taken only from what our
 * server stored in the order, and anything unclear is left for a person.
 */
export async function reconcilePayment(
    supabase: SupabaseClient, id: string, options: { apply?: boolean; acceptAmount?: boolean } = {}
): Promise<ReconcileReport> {
    if (!isPayPalId(id)) throw new Error('This is not a PayPal order ID or capture ID.');
    const report: ReconcileReport = {
        orderId: null, captureId: null, captureStatus: null, paid: null, userId: null, paidPlan: null,
        currentPlan: null, localStatus: null, action: 'manual_review', reason: '', applied: false,
    };
    const finish = (action: ReconcileReport['action'], reason: string) => Object.assign(report, { action, reason });

    let orderId: string | null;
    try {
        orderId = await findOrderId(id);
    } catch (error) {
        if (isMissing(error)) {
            return finish('manual_review', `PayPal (${getPayPalEnvironment()}) has no order or capture with this ID.`);
        }
        throw error;
    }
    if (!orderId) return finish('manual_review', 'PayPal did not link this capture to an order. Look up its order ID in PayPal.');
    report.orderId = orderId;

    const order = await getPayPalOrder(orderId);
    const capture = getCapture(order);
    const owner = getOwner(order);
    const payment = await findPayment(supabase, orderId);
    report.captureId = capture?.id ?? null;
    report.captureStatus = capture?.status ?? null;
    report.paid = capture?.amount ? `${capture.amount.value} ${capture.amount.currency_code}` : null;
    report.userId = payment?.user_id ?? owner?.userId ?? null;
    report.paidPlan = payment?.plan_key ?? owner?.planKey ?? null;
    report.localStatus = payment?.status ?? null;

    if (!capture) return finish('nothing_to_do', `The order is ${order.status} and no money was captured.`);
    if (!owner) return finish('manual_review', 'The order does not say which account and plan it was for.');

    const { data: profile, error } = await supabase.from('profiles').select('id').eq('id', owner.userId).maybeSingle();
    if (error) throw new Error(`Profile read failed: ${error.message}`);
    if (!profile) return finish('manual_review', 'The account that created this order no longer exists.');
    report.currentPlan = (await getEntitlement(owner.userId, supabase)).plan;

    if (capture.status === 'PENDING') return finish('wait', 'PayPal has not finished this payment yet.');
    if (capture.status === 'DECLINED' || capture.status === 'FAILED') {
        return finish('nothing_to_do', 'PayPal declined the payment, so no money was taken.');
    }
    if (payment?.status === 'refunded' || payment?.status === 'reversed') {
        return finish('nothing_to_do', `This payment is already recorded as ${payment.status}.`);
    }

    if (capture.status === 'REFUNDED') {
        finish('record_refund', 'PayPal refunded this payment. Access that depends on it will end.');
    } else if (payment?.fulfilled_at) {
        return finish('nothing_to_do', `This payment was already applied on ${payment.fulfilled_at} (${payment.outcome}).`);
    } else {
        const paidCents = toCents(capture.amount?.value);
        // Payments made before a price change do not match today's price.
        const useOldPrice = !payment && options.acceptAmount && capture.amount?.currency_code === CURRENCY && !!paidCents;
        const expected = useOldPrice ? capture.amount!.value! : PLAN_PRICES[owner.planKey].toFixed(2);
        const candidate = payment ?? {
            order_id: orderId, user_id: owner.userId, plan_key: owner.planKey, expected_amount: expected,
            currency: CURRENCY, environment: getPayPalEnvironment(),
        } as PaymentRow;

        const problem = checkCapturedOrder(order, candidate);
        if (problem) {
            const hint = problem === 'amount_mismatch' && !payment
                ? ` Paid ${report.paid}, current price ${expected} ${CURRENCY}. If this was the price at the time, add --accept-amount.` : '';
            return finish('manual_review', `Check failed: ${problem}.${hint}`);
        }
        finish('activate', `The payment is complete and matches the account. Plan "${owner.planKey}" will be applied.`);
        if (options.apply && useOldPrice) {
            await insertPayment(supabase, {
                orderId, userId: owner.userId, planKey: owner.planKey, amount: expected, source: 'reconcile',
            });
        }
    }

    if (options.apply) {
        report.result = await settleOrder(supabase, orderId, 'reconcile');
        report.applied = report.result.state === 'active' || report.result.state === 'refunded';
        report.currentPlan = (await getEntitlement(owner.userId, supabase)).plan;
    }
    return report;
}
