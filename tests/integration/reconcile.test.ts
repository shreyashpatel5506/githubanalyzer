import { describe, expect, it } from 'vitest';
import { reconcilePayment } from '@/app/lib/reconcile';
import { resolveUserPlan } from '@/app/lib/entitlements';
import { createAdminClient } from '@/app/lib/supabase';
import { ALICE, paypal, rows, setupBackend } from '../support/harness';

setupBackend();

function paidOrder(customId: string | undefined = `${ALICE}:pro`, value = '3.00') {
    const order = paypal.addOrder(customId, value);
    return { orderId: order.id, captureId: paypal.charge(order.id).id };
}
const run = (id: string, options = {}) => reconcilePayment(createAdminClient(), id, options);

describe('payment recovery', () => {
    it('PAY-021 a dry run finds the payment and writes nothing', async () => {
        const { orderId } = paidOrder();
        expect(await run(orderId)).toMatchObject({
            action: 'activate', applied: false, userId: ALICE, paidPlan: 'pro', currentPlan: 'free', paid: '3.00 USD',
        });
        expect(await rows('SELECT * FROM payments')).toEqual([]);
        expect(await resolveUserPlan(ALICE)).toBe('free');
    });

    it('PAY-021 and 026 applies by capture ID, and repeating it changes nothing', async () => {
        const { orderId, captureId } = paidOrder();
        expect(await run(captureId, { apply: true })).toMatchObject({ orderId, applied: true, currentPlan: 'pro' });
        expect(await run(captureId, { apply: true })).toMatchObject({ action: 'nothing_to_do', applied: false });
        expect(await rows('SELECT * FROM plan_change_history')).toHaveLength(1);
        // Sold before the 30-day plans, so it has no end date.
        expect(await rows('SELECT ends_at FROM subscriptions')).toEqual([{ ends_at: null }]);
    });

    it('a payment at an earlier price needs an explicit decision', async () => {
        const { orderId } = paidOrder(`${ALICE}:pro`, '8.00');
        expect(await run(orderId, { apply: true })).toMatchObject({ action: 'manual_review', applied: false });
        expect(await run(orderId, { apply: true, acceptAmount: true })).toMatchObject({ applied: true, currentPlan: 'pro' });
        expect(await rows('SELECT expected_amount FROM payments')).toEqual([{ expected_amount: '8.00' }]);
    });

    it('never guesses an owner', async () => {
        const noOwner = paypal.addOrder(undefined, '3.00');
        paypal.charge(noOwner.id);
        expect(await run(noOwner.id, { apply: true, acceptAmount: true })).toMatchObject({ action: 'manual_review' });
        const gone = paidOrder('33333333-3333-4333-8333-333333333333:pro');
        expect(await run(gone.orderId, { apply: true })).toMatchObject({ action: 'manual_review' });
        expect(await rows('SELECT * FROM payments')).toEqual([]);
    });

    it('reports unpaid, refunded, unknown and malformed IDs', async () => {
        expect(await run(paypal.addOrder(`${ALICE}:pro`, '3.00').id, { apply: true })).toMatchObject({ action: 'nothing_to_do' });
        expect(await run('ABCDEFGH123456789')).toMatchObject({ action: 'manual_review' });
        await expect(run('x; drop table')).rejects.toThrow('not a PayPal');

        const { orderId } = paidOrder();
        await run(orderId, { apply: true });
        paypal.captureOf(orderId)!.status = 'REFUNDED';
        expect(await run(orderId, { apply: true })).toMatchObject({ action: 'record_refund', applied: true, currentPlan: 'free' });
    });
});
