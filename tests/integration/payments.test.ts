import { describe, expect, it } from 'vitest';
import { GET as returnFromPayPal, POST as capture } from '@/app/api/payments/paypal/capture/route';
import { POST as createOrder } from '@/app/api/payments/paypal/create-order/route';
import { POST as createCheckout } from '@/app/api/create-checkout/route';
import { GET as bugsRoute } from '@/app/api/repos/[owner]/[repo]/bugs/route';
import { GET as getProfile } from '@/app/api/profile/route';
import { POST as webhook } from '@/app/api/webhooks/paypal/route';
import { captureAndSettle } from '@/app/lib/payments';
import { createAdminClient } from '@/app/lib/supabase';
import { ALICE, BOB, database, paypal, post, rows, setCookie, signIn, setupBackend } from '../support/harness';

setupBackend();

const SIGNATURE = {
    'paypal-auth-algo': 'SHA256withRSA', 'paypal-cert-url': 'https://api.paypal.com/cert', 'paypal-transmission-id': 't-1',
    'paypal-transmission-sig': 'valid', 'paypal-transmission-time': '2026-12-26T00:00:00Z',
};
const sendWebhook = (event: unknown, headers: Record<string, string> = SIGNATURE) =>
    webhook(post('/api/webhooks/paypal', event, headers));

async function startOrder(planKey: string, user = ALICE): Promise<string> {
    await signIn(user);
    const res = await createOrder(post('/api/payments/paypal/create-order', { planKey }));
    expect(res.status).toBe(200);
    const { orderId } = await res.json();
    paypal.approve(orderId);
    return orderId;
}
async function confirm(orderId: string) {
    const res = await capture(post('/api/payments/paypal/capture', { orderId }));
    return { status: res.status, ...(await res.json()) };
}
async function planOf(user = ALICE): Promise<string> {
    await signIn(user);
    return (await (await getProfile()).json()).plan;
}
const daysLeft = async () => (await rows<{ days: number }>("SELECT round(extract(epoch FROM ends_at - now()) / 86400)::int AS days FROM subscriptions WHERE status = 'active'"))[0].days;
const payments = () => rows<{ status: string; fulfilled_at: string | null; outcome: string; last_error: string }>('SELECT * FROM payments ORDER BY created_at');
const history = () => rows<{ old_plan_key: string; new_plan_key: string }>('SELECT * FROM plan_change_history ORDER BY created_at');

describe('checkout', () => {
    it('PAY-001 Free to Pro updates payment, subscription, profile and history', async () => {
        const orderId = await startOrder('pro');
        const paidPage = async () => (await bugsRoute(new Request('http://localhost:3000/x'), { params: Promise.resolve({ owner: 'octocat', repo: 'demo' }) })).status;
        expect(await paidPage()).toBe(403);
        expect(await payments()).toMatchObject([{ status: 'pending', fulfilled_at: null }]);
        expect(await confirm(orderId)).toMatchObject({ status: 200, state: 'active', plan: 'pro' });
        expect(await paidPage()).toBe(200);

        expect(await payments()).toMatchObject([{ status: 'completed', outcome: 'activated', user_id: ALICE, expected_amount: '3.00' }]);
        expect(await rows('SELECT plan_key, status FROM subscriptions')).toEqual([{ plan_key: 'pro', status: 'active' }]);
        expect(await daysLeft()).toBe(30);
        expect(await rows('SELECT subscription_plan FROM profiles WHERE id = $1', [ALICE])).toEqual([{ subscription_plan: 'pro' }]);
        expect(await history()).toMatchObject([{ old_plan_key: 'free', new_plan_key: 'pro' }]);
        expect(await planOf()).toBe('pro');
        expect(await planOf(BOB)).toBe('free');
    });

    it('PAY-002 Free to Pro Plus', async () => {
        expect(await confirm(await startOrder('pro_plus'))).toMatchObject({ state: 'active', plan: 'pro_plus' });
        expect(await planOf()).toBe('pro_plus');
    });

    it('PAY-003 Pro to Pro Plus keeps one active subscription', async () => {
        await confirm(await startOrder('pro'));
        await confirm(await startOrder('pro_plus'));
        expect(await planOf()).toBe('pro_plus');
        expect(await rows("SELECT plan_key FROM subscriptions WHERE status = 'active'")).toEqual([{ plan_key: 'pro_plus' }]);
        expect(await history()).toMatchObject([{ new_plan_key: 'pro' }, { old_plan_key: 'pro', new_plan_key: 'pro_plus' }]);
    });

    it('PAY-004 a canceled, unapproved order changes nothing', async () => {
        await signIn(ALICE);
        const { orderId } = await (await createOrder(post('/x', { planKey: 'pro' }))).json();
        expect(await confirm(orderId)).toMatchObject({ state: 'not_captured' });
        expect(paypal.charges).toEqual([]);
        expect(await planOf()).toBe('free');
    });

    it.each(['DECLINED', 'INSTRUMENT_DECLINED'] as const)('PAY-005 a failed payment (%s) changes nothing', async (mode) => {
        const orderId = await startOrder('pro');
        paypal.captureMode = mode;
        expect(await confirm(orderId)).toMatchObject({ status: 402, state: 'failed' });
        expect(await payments()).toMatchObject([{ status: 'failed', fulfilled_at: null }]);
        expect(await planOf()).toBe('free');
    });

    it('PAY-006 a pending payment activates only after PayPal completes it', async () => {
        const orderId = await startOrder('pro');
        paypal.captureMode = 'PENDING';
        expect(await confirm(orderId)).toMatchObject({ status: 202, state: 'pending' });
        expect(await planOf()).toBe('free');

        paypal.captureOf(orderId)!.status = 'COMPLETED';
        expect((await sendWebhook(paypal.webhook('PAYMENT.CAPTURE.COMPLETED', orderId))).status).toBe(200);
        expect(await planOf()).toBe('pro');
    });

    it('PAY-007 a browser closed after the charge is completed by the webhook', async () => {
        const orderId = await startOrder('pro');
        paypal.charge(orderId);
        await sendWebhook(paypal.webhook('PAYMENT.CAPTURE.COMPLETED', orderId));
        expect(await planOf()).toBe('pro');
    });

    it('PAY-008, 009 and 011 repeated confirmations charge and activate once', async () => {
        const orderId = await startOrder('pro');
        const first = await Promise.all([confirm(orderId), confirm(orderId), confirm(orderId)]);
        expect(first.map(({ state }) => state)).toEqual(['active', 'active', 'active']);
        expect(await confirm(orderId)).toMatchObject({ state: 'active' });
        expect(paypal.charges).toEqual([orderId]);
        expect(await history()).toHaveLength(1);
    });

    it('PAY-011 an order PayPal already captured is settled, not failed', async () => {
        const orderId = await startOrder('pro');
        paypal.charge(orderId);
        expect(await confirm(orderId)).toMatchObject({ state: 'active' });
        expect(paypal.captureCalls).toBe(1);
    });

    it('a lost capture answer is resolved from PayPal’s record', async () => {
        const orderId = await startOrder('pro');
        paypal.captureMode = 'LOST_RESPONSE';
        expect(await confirm(orderId)).toMatchObject({ state: 'active' });
        expect(paypal.charges).toHaveLength(1);
    });

    it('a PayPal outage before the charge is not reported as success', async () => {
        const orderId = await startOrder('pro');
        paypal.captureMode = 'OUTAGE';
        expect(await confirm(orderId)).toMatchObject({ state: 'not_captured' });
        expect(await planOf()).toBe('free');
    });

    it('PAY-012 an expired session is told to sign in, and can finish afterwards', async () => {
        const orderId = await startOrder('pro');
        await signIn(null);
        expect(await confirm(orderId)).toMatchObject({ status: 401, state: 'unauthenticated' });
        expect(paypal.charges).toEqual([]);
        await signIn(ALICE);
        expect(await confirm(orderId)).toMatchObject({ state: 'active' });
    });

    it('PAY-013 no order is offered and no charge made while the database is down', async () => {
        const orderId = await startOrder('pro');
        database.failWhen = () => true;
        expect(await confirm(orderId)).toMatchObject({ status: 503, state: 'unavailable' });
        const res = await createOrder(post('/x', { planKey: 'pro' }));
        expect(res.status).toBe(503);
        expect((await res.json()).orderId).toBeUndefined();
        expect(paypal.charges).toEqual([]);
    });

    it('no order ID reaches the browser when the pending record cannot be saved', async () => {
        await signIn(ALICE);
        database.failWhen = (method, path) => method === 'POST' && path === 'payments';
        const res = await createOrder(post('/x', { planKey: 'pro' }));
        expect(res.status).toBe(503);
        expect((await res.json()).orderId).toBeUndefined();
    });

    it('PAY-014 the capture answer has no custom_id on the purchase unit and still activates', async () => {
        const orderId = await startOrder('pro');
        await confirm(orderId);
        const unit = paypal.orders.get(orderId)!.purchase_units[0];
        expect(unit.custom_id).toBeUndefined();
        expect(unit.payments!.captures[0].custom_id).toBe(`${ALICE}:pro`);
        expect(await planOf()).toBe('pro');
    });

    it.each([
        ['PAY-015 a wrong amount', { value: '0.01', currency_code: 'USD' }, 'amount_mismatch'],
        ['PAY-016 a wrong currency', { value: '3.00', currency_code: 'INR' }, 'currency_mismatch'],
    ])('%s goes to review and activates nothing', async (_name, amount, reason) => {
        const orderId = await startOrder('pro');
        paypal.orders.get(orderId)!.purchase_units[0].amount = amount;
        expect(await confirm(orderId)).toMatchObject({ state: 'review' });
        expect(await payments()).toMatchObject([{ status: 'review', last_error: reason }]);
        expect(await planOf()).toBe('free');
    });

    it('PAY-017 another account cannot use the payment', async () => {
        const orderId = await startOrder('pro');
        await signIn(BOB);
        expect(await confirm(orderId)).toMatchObject({ status: 404, state: 'not_found' });
        expect(paypal.charges).toEqual([]);
        expect(await planOf(BOB)).toBe('free');
    });

    it('a payment to a different PayPal merchant goes to review', async () => {
        process.env.PAYPAL_MERCHANT_ID = 'SOMEONEELSE';
        expect(await confirm(await startOrder('pro'))).toMatchObject({ state: 'review' });
        expect(await planOf()).toBe('free');
    });

    it('PAY-024 a second tab is not charged once the plan is active', async () => {
        const first = await startOrder('pro');
        const second = await startOrder('pro');
        await confirm(first);
        expect(await confirm(second)).toMatchObject({ state: 'already_active' });
        expect(paypal.charges).toEqual([first]);
        const res = await createOrder(post('/x', { planKey: 'pro' }));
        expect(res.status).toBe(409);
    });

    it('PAY-025 a charge whose activation fails is reported and finished later', async () => {
        const orderId = await startOrder('pro');
        database.failWhen = (_method, path) => path === 'rpc/fulfill_payment';
        expect(await confirm(orderId)).toMatchObject({ status: 503, state: 'activation_pending' });
        expect(paypal.charges).toEqual([orderId]);
        expect(await rows('SELECT * FROM subscriptions')).toEqual([]);

        database.failWhen = null;
        expect(await confirm(orderId)).toMatchObject({ state: 'active' });
        expect(paypal.charges).toEqual([orderId]);
    });

    it('PAY-027 and 028 the plan follows the account to a new login or device', async () => {
        await confirm(await startOrder('pro'));
        await signIn(null);
        expect((await getProfile()).status).toBe(401);
        expect(await planOf()).toBe('pro');
    });

    it('the PayPal return URL only redirects', async () => {
        const orderId = await startOrder('pro');
        const res = await returnFromPayPal(new Request(`http://localhost:3000/api/payments/paypal/capture?token=${orderId}&PayerID=X`));
        expect(res.headers.get('location')).toBe(`http://localhost:3000/pricing?payment=processing&order=${orderId}`);
        expect(paypal.captureCalls).toBe(0);
        const bad = await returnFromPayPal(new Request('http://localhost:3000/api/payments/paypal/capture?token=../../x'));
        expect(bad.headers.get('location')).toContain('payment=missing_token');
    });

    it('the browser cannot choose a price, a user or an unknown plan', async () => {
        await signIn(ALICE);
        const res = await createOrder(post('/x', { planKey: 'pro', amount: '0.01', userId: BOB }));
        const { orderId } = await res.json();
        const unit = paypal.orders.get(orderId)!.purchase_units[0];
        expect(unit).toMatchObject({ custom_id: `${ALICE}:pro`, amount: { value: '3.00', currency_code: 'USD' } });
        for (const planKey of ['free', 'enterprise', 'constructor', null]) {
            expect((await createOrder(post('/x', { planKey }))).status).toBe(400);
        }
    });

    it('the plan switch endpoint cannot grant a paid plan', async () => {
        await signIn(ALICE);
        expect((await createCheckout(post('/x', { planKey: 'pro' }))).status).toBe(400);
        expect(await planOf()).toBe('free');
    });

    it('switching to Free works and can be followed by a new purchase', async () => {
        await confirm(await startOrder('pro'));
        expect((await createCheckout(post('/x', { planKey: 'free' }))).status).toBe(200);
        expect(await planOf()).toBe('free');
        await confirm(await startOrder('pro'));
        expect(await planOf()).toBe('pro');
    });

    it('unsigned identity cookies and headers are ignored', async () => {
        await signIn(null);
        setCookie('cc_user_id', ALICE);
        setCookie('cc_session', 'forged.token.value');
        expect((await getProfile()).status).toBe(401);
        expect((await createOrder(post('/x', { planKey: 'pro' }, { 'x-user-id': ALICE }))).status).toBe(401);
    });
});

describe('expiry', () => {
    it('PAY-023 an expired subscription returns to Free and can be bought again', async () => {
        await confirm(await startOrder('pro'));
        await rows("UPDATE subscriptions SET ends_at = now() - interval '1 day'");
        expect(await planOf()).toBe('free');
        await confirm(await startOrder('pro'));
        expect(await planOf()).toBe('pro');
    });

    it('a renewal near the end adds 30 days to the days left', async () => {
        await confirm(await startOrder('pro'));
        const again = await createOrder(post('/x', { planKey: 'pro' }));
        expect(again.status).toBe(409);
        await rows("UPDATE subscriptions SET ends_at = now() + interval '5 days'");
        const orderId = await startOrder('pro');
        expect(await confirm(orderId)).toMatchObject({ state: 'active', plan: 'pro' });
        expect(await confirm(orderId)).toMatchObject({ state: 'active' });
        expect(await daysLeft()).toBe(35);
        expect(paypal.charges).toHaveLength(2);
    });

    it('an upgrade starts its own 30 days', async () => {
        await confirm(await startOrder('pro'));
        await rows("UPDATE subscriptions SET ends_at = now() + interval '3 days'");
        await confirm(await startOrder('pro_plus'));
        expect(await planOf()).toBe('pro_plus');
        expect(await daysLeft()).toBe(30);
    });

    it('an order from before the 30-day plans has no end date, and stays without one', async () => {
        const orderId = await startOrder('pro');
        delete paypal.orders.get(orderId)!.purchase_units[0].reference_id;
        await confirm(orderId);
        expect(await rows('SELECT ends_at FROM subscriptions')).toEqual([{ ends_at: null }]);
        expect((await createOrder(post('/x', { planKey: 'pro' }))).status).toBe(409);
        expect(await planOf()).toBe('pro');
    });

    it('a database error never shows a paying user as Free', async () => {
        await confirm(await startOrder('pro'));
        database.failWhen = (_method, path) => path === 'subscriptions';
        const res = await getProfile();
        expect(res.status).toBe(500);
        expect((await res.json()).plan).toBeUndefined();
    });
});

describe('webhooks', () => {
    it('PAY-010 a duplicate event is acknowledged and applied once', async () => {
        const orderId = await startOrder('pro');
        paypal.charge(orderId);
        const event = paypal.webhook('PAYMENT.CAPTURE.COMPLETED', orderId, 'WH-SAME');
        expect((await sendWebhook(event)).status).toBe(200);
        expect(await (await sendWebhook(event)).json()).toMatchObject({ duplicate: true });
        expect(await history()).toHaveLength(1);
        expect(await rows('SELECT processed, attempts FROM webhook_events')).toEqual([{ processed: true, attempts: 1 }]);
    });

    it('PAY-018 and 020 a late webhook after the browser changes nothing', async () => {
        const orderId = await startOrder('pro');
        await confirm(orderId);
        await sendWebhook(paypal.webhook('PAYMENT.CAPTURE.COMPLETED', orderId));
        expect(await history()).toHaveLength(1);
    });

    it('PAY-019 the webhook can arrive before the browser', async () => {
        const orderId = await startOrder('pro');
        paypal.charge(orderId);
        await sendWebhook(paypal.webhook('PAYMENT.CAPTURE.COMPLETED', orderId));
        expect(await confirm(orderId)).toMatchObject({ state: 'active' });
        expect(await history()).toHaveLength(1);
    });

    it('PAY-022 a refund removes access and a late completed event does not restore it', async () => {
        const orderId = await startOrder('pro');
        await confirm(orderId);
        paypal.captureOf(orderId)!.status = 'REFUNDED';
        await sendWebhook(paypal.webhook('PAYMENT.CAPTURE.REFUNDED', orderId));
        expect(await planOf()).toBe('free');
        expect(await payments()).toMatchObject([{ status: 'refunded' }]);

        paypal.captureOf(orderId)!.status = 'COMPLETED';
        await sendWebhook(paypal.webhook('PAYMENT.CAPTURE.COMPLETED', orderId));
        expect(await planOf()).toBe('free');
        expect(await confirm(orderId)).toMatchObject({ state: 'refunded' });
    });

    it('a partial refund is recorded and keeps access', async () => {
        const orderId = await startOrder('pro');
        await confirm(orderId);
        paypal.captureOf(orderId)!.status = 'PARTIALLY_REFUNDED';
        await sendWebhook(paypal.webhook('PAYMENT.CAPTURE.REFUNDED', orderId));
        expect(await payments()).toMatchObject([{ status: 'partially_refunded' }]);
        expect(await planOf()).toBe('pro');
    });

    it('a reversal of the upgrade falls back to the earlier paid plan', async () => {
        await confirm(await startOrder('pro'));
        const upgrade = await startOrder('pro_plus');
        await confirm(upgrade);
        await sendWebhook(paypal.webhook('PAYMENT.CAPTURE.REVERSED', upgrade));
        expect(await planOf()).toBe('pro');
    });

    it('PAY-029 an older Pro payment does not downgrade Pro Plus', async () => {
        const older = await startOrder('pro');
        paypal.charge(older);
        await confirm(await startOrder('pro_plus'));
        await sendWebhook(paypal.webhook('PAYMENT.CAPTURE.COMPLETED', older));
        expect(await planOf()).toBe('pro_plus');
        expect(await rows('SELECT outcome FROM payments WHERE order_id = $1', [older])).toEqual([{ outcome: 'superseded' }]);
    });

    it('PAY-030 invalid and missing signatures are rejected and not stored', async () => {
        const orderId = await startOrder('pro');
        paypal.charge(orderId);
        const event = paypal.webhook('PAYMENT.CAPTURE.COMPLETED', orderId);
        expect((await sendWebhook(event, { ...SIGNATURE, 'paypal-transmission-sig': 'forged' })).status).toBe(401);
        expect((await sendWebhook(event, {})).status).toBe(401);
        expect((await sendWebhook('not json')).status).toBe(400);
        expect(await rows('SELECT * FROM webhook_events')).toEqual([]);
        expect(await planOf()).toBe('free');
    });

    it('a failed event answers 500 and succeeds when PayPal retries it', async () => {
        const orderId = await startOrder('pro');
        paypal.charge(orderId);
        const event = paypal.webhook('PAYMENT.CAPTURE.COMPLETED', orderId);
        database.failWhen = (_method, path) => path === 'rpc/fulfill_payment';
        expect((await sendWebhook(event)).status).toBe(500);
        expect(await rows('SELECT processed, attempts FROM webhook_events')).toEqual([{ processed: false, attempts: 1 }]);
        database.failWhen = null;
        expect((await sendWebhook(event)).status).toBe(200);
        expect(await rows('SELECT processed, attempts FROM webhook_events')).toEqual([{ processed: true, attempts: 2 }]);
        expect(await planOf()).toBe('pro');
    });

    it('an approved order unlocks nothing', async () => {
        const orderId = await startOrder('pro');
        await sendWebhook(paypal.webhook('CHECKOUT.ORDER.APPROVED', orderId));
        expect(await payments()).toMatchObject([{ status: 'approved' }]);
        expect(await planOf()).toBe('free');
    });

    it('an order from before the payments table is activated for its owner', async () => {
        const order = paypal.addOrder(`${ALICE}:pro`, '3.00');
        paypal.charge(order.id);
        await sendWebhook(paypal.webhook('PAYMENT.CAPTURE.COMPLETED', order.id));
        expect(await planOf()).toBe('pro');
    });

    it('a payment without a known owner is flagged, never assigned', async () => {
        const order = paypal.addOrder(undefined, '3.00');
        paypal.charge(order.id);
        expect((await sendWebhook(paypal.webhook('PAYMENT.CAPTURE.COMPLETED', order.id))).status).toBe(200);
        expect(await rows('SELECT last_error FROM webhook_events')).toEqual([{ last_error: 'review:owner_unknown' }]);
        expect(await rows('SELECT * FROM subscriptions')).toEqual([]);
    });

    it('browser and webhook at the same time activate once', async () => {
        const orderId = await startOrder('pro');
        paypal.charge(orderId);
        await Promise.all([
            captureAndSettle(createAdminClient(), orderId),
            sendWebhook(paypal.webhook('PAYMENT.CAPTURE.COMPLETED', orderId)),
            sendWebhook(paypal.webhook('PAYMENT.CAPTURE.COMPLETED', orderId)),
        ]);
        expect(await history()).toHaveLength(1);
    });
});
