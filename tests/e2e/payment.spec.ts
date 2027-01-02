import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { DATABASE_URL, PAYPAL_URL, SERVICE_KEY } from '../support/ports';
import { chargeInPayPal, chargesOf, expect, openCheckout, pay, sendWebhook, setCaptureMode, sql, status, test } from '../support/browser';

test('a guest sees prices and is asked to sign in', async ({ page }) => {
    await page.goto('/pricing');
    await expect(page.getByText('$3', { exact: true })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Sign in to choose Pro', exact: true })).toHaveAttribute('href', /auth\/github\/start\?next=%2Fpricing$/);
    await expect(page.getByRole('button', { name: /Choose/ })).toHaveCount(0);
});

test('Free to Pro updates the plan everywhere without a reload', async ({ page, context, newUser }) => {
    const user = await newUser();
    const otherTab = await context.newPage();
    await otherTab.goto('/profile');
    await expect(otherTab.getByText('FREE', { exact: true })).toBeVisible();

    await openCheckout(page, 'Pro');
    await pay(page);
    await expect(status(page)).toHaveText('Payment successful. Your plan is now active.');
    await expect(page.getByRole('banner').getByText('PRO', { exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Done' }).click();
    await expect(page.getByRole('button', { name: 'Current Plan' })).toBeVisible();

    await expect(otherTab.getByRole('main').getByText('PRO', { exact: true })).toBeVisible();
    await expect(otherTab.getByText('Locked')).toHaveCount(0);
    expect(await chargesOf(user.id)).toHaveLength(1);
});

test('Pro to Pro Plus, then the lower plan cannot be bought', async ({ page, newUser }) => {
    await newUser('pro');
    await openCheckout(page, 'Pro Plus');
    await pay(page);
    await expect(status(page)).toContainText('Payment successful');
    await page.getByRole('button', { name: 'Done' }).click();
    await expect(page.getByRole('button', { name: 'Included in Pro Plus' })).toBeDisabled();
});

test('cancel leaves the plan unchanged and allows another try', async ({ page, newUser }) => {
    const user = await newUser();
    await openCheckout(page, 'Pro');
    await page.getByRole('button', { name: 'Cancel in PayPal' }).click();
    await expect(status(page)).toHaveText('Payment canceled. You have not been charged.');
    expect(await chargesOf(user.id)).toEqual([]);
    await pay(page);
    await expect(status(page)).toContainText('Payment successful');
});

test('a declined payment is explained and can be retried', async ({ page, newUser }) => {
    const user = await newUser();
    await setCaptureMode(user.id, 'INSTRUMENT_DECLINED');
    await openCheckout(page, 'Pro');
    await pay(page);
    await expect(status(page)).toContainText('was declined');
    await setCaptureMode(user.id, 'COMPLETED');
    await pay(page);
    await expect(status(page)).toContainText('Payment successful');
});

test('a pending payment never shows success and blocks a second payment', async ({ page, newUser }) => {
    test.setTimeout(90_000);
    const user = await newUser();
    await setCaptureMode(user.id, 'PENDING');
    await openCheckout(page, 'Pro');
    await pay(page);
    await expect(status(page)).toHaveText('Verifying your payment with PayPal.');
    await expect(status(page)).toContainText('still reviewing', { timeout: 45_000 });
    await expect(page.getByRole('button', { name: 'Pay with PayPal' })).toBeHidden();
    await page.getByRole('button', { name: 'Close' }).click();
    await expect(page.getByRole('button', { name: 'Choose Pro', exact: true })).toBeDisabled();
    await expect(page.getByText('Payment successful')).toHaveCount(0);
});

test('a refresh while the payment is processing still finishes, with one charge', async ({ page, newUser }) => {
    const user = await newUser();
    await openCheckout(page, 'Pro');
    await page.route('**/api/payments/paypal/capture', async (route) => {
        await new Promise((resolve) => setTimeout(resolve, 2500));
        await route.continue().catch(() => undefined);
    });
    await pay(page);
    await expect(status(page)).toContainText('Processing your payment');
    await expect(page.getByRole('button', { name: 'Close' })).toBeDisabled();
    await page.reload();
    await expect(page.getByText('Payment successful. Your plan is now active.')).toBeVisible();
    expect(await chargesOf(user.id)).toHaveLength(1);
});

test('charged but not activated: says so, does not ask to pay again, and recovers', async ({ page, newUser }) => {
    await newUser();
    let failures = 2;
    await page.route('**/api/payments/paypal/capture', (route) => (failures-- > 0
        ? route.fulfill({ status: 503, json: { state: 'activation_pending' } }) : route.continue()));
    await openCheckout(page, 'Pro');
    await pay(page);
    await expect(status(page)).toHaveText('Verifying your payment with PayPal.');
    await expect(status(page)).toContainText('Payment successful');
});

test('a browser closed after the charge is finished by the webhook', async ({ page, context, newUser }) => {
    const user = await newUser();
    await openCheckout(page, 'Pro');
    await page.route('**/api/payments/paypal/capture', (route) => route.abort());
    await pay(page);
    await expect(status(page)).toContainText('Verifying');
    const [{ order_id: orderId }] = await sql('SELECT order_id FROM payments WHERE user_id = $1', [user.id]);
    await page.close();
    await chargeInPayPal(orderId);
    expect((await sendWebhook('PAYMENT.CAPTURE.COMPLETED', orderId)).status).toBe(200);

    const later = await context.newPage();
    await later.goto('/profile');
    await expect(later.getByRole('main').getByText('PRO', { exact: true })).toBeVisible();
});

test('a session that ends during payment is finished after signing in again', async ({ page, newUser }) => {
    const user = await newUser();
    await openCheckout(page, 'Pro');
    await page.route('**/api/payments/paypal/capture', async (route) => { await user.signOut(); await route.fulfill({ status: 401, json: { state: 'unauthenticated' } }); }, { times: 1 });
    await pay(page);
    await expect(status(page)).toContainText('Your session ended');
    await user.signIn();
    await page.goto('/pricing');
    await expect(page.getByText('Payment successful. Your plan is now active.')).toBeVisible();
    expect(await chargesOf(user.id)).toHaveLength(1);
});

test('a second tab with an old page cannot pay twice', async ({ page, context, newUser }) => {
    const user = await newUser();
    const second = await context.newPage();
    await openCheckout(page, 'Pro');
    await openCheckout(second, 'Pro');
    await pay(page);
    await expect(status(page)).toContainText('Payment successful');
    await pay(second);
    await expect(second.getByTestId('payment-status')).toContainText('already active');
    expect(await chargesOf(user.id)).toHaveLength(1);
});

test('the URL alone never shows success or changes a plan', async ({ page, newUser }) => {
    const user = await newUser();
    await page.goto('/pricing?payment=success&plan=pro_plus');
    await expect(page.getByRole('button', { name: 'Current Plan' })).toBeVisible();
    await expect(page.getByText(/successful|now active/)).toHaveCount(0);
    await page.goto('/pricing?payment=processing&order=SOMEONEELSES00001');
    await expect(page.getByText('does not belong to the account')).toBeVisible();
    expect(await sql('SELECT * FROM subscriptions WHERE user_id = $1', [user.id])).toEqual([]);
});

test('PayPal script or order problems are explained', async ({ page, newUser }) => {
    await newUser();
    await page.route('https://www.paypal.com/sdk/js**', (route) => route.abort());
    await page.goto('/pricing');
    await page.getByRole('button', { name: 'Choose Pro', exact: true }).click();
    await expect(page.getByText('Payment methods could not be loaded')).toBeVisible();
    await page.unroute('https://www.paypal.com/sdk/js**');
    await page.getByRole('button', { name: 'Try again' }).click();
    await expect(page.getByRole('button', { name: 'Pay with PayPal' })).toBeVisible();

    await page.route('**/api/payments/paypal/create-order', (route) => route.fulfill({ status: 503, json: { error: 'We could not start the payment. You have not been charged. Please try again.' } }));
    await pay(page);
    await expect(status(page)).toContainText('You have not been charged');
});

test('switching to Free asks first and applies at once', async ({ page, newUser }) => {
    await newUser('pro');
    await page.goto('/pricing');
    await page.getByRole('button', { name: 'Switch to Free' }).click();
    await expect(page.getByText('You will lose access to paid features')).toBeVisible();
    await page.getByRole('dialog').getByRole('button', { name: 'Switch to Free' }).click();
    await expect(status(page)).toHaveText('You are now on the Free plan.');
    await expect(page.getByRole('banner').getByText('PRO', { exact: true })).toHaveCount(0);
});

test('a plan that ends soon can be renewed', async ({ page, newUser }) => {
    const user = await newUser('pro', new Date(Date.now() + 5 * 86_400_000).toISOString());
    await page.goto('/pricing');
    await page.getByRole('button', { name: 'Renew Pro', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Renew Pro' })).toBeVisible();
    await expect(page.getByText('added to the days you have left')).toBeVisible();
    await pay(page);
    await expect(status(page)).toContainText('Payment successful');
    await page.getByRole('button', { name: 'Done' }).click();
    await expect(page.getByRole('button', { name: 'Current Plan' })).toBeDisabled();
    const [{ days }] = await sql("SELECT round(extract(epoch FROM ends_at - now()) / 86400)::int AS days FROM subscriptions WHERE user_id = $1 AND status = 'active'", [user.id]);
    expect(days).toBe(35);
});

test('an expired subscription is shown as Free and can be bought again', async ({ page, newUser }) => {
    await newUser('pro', '2026-01-01T00:00:00Z');
    await page.goto('/profile');
    await expect(page.getByText('FREE', { exact: true })).toBeVisible();
    await openCheckout(page, 'Pro');
});

test('on a slow connection no plan is shown or sold before it is known', async ({ page, newUser }) => {
    await newUser('pro');
    await page.route('**/api/**', async (route) => {
        await new Promise((resolve) => setTimeout(resolve, 1500));
        await route.continue();
    });
    await page.goto('/pricing');
    await expect(page.getByText('$3', { exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Choose Pro Plus' })).toBeDisabled();
    await expect(page.getByRole('link', { name: 'Continue with GitHub' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Current Plan' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Choose Pro Plus' })).toBeEnabled();
});

test('the recovery command activates a charged customer, who sees the plan', async ({ page, newUser }) => {
    const user = await newUser();
    await openCheckout(page, 'Pro');
    await page.route('**/api/payments/paypal/capture', (route) => route.abort());
    await pay(page);
    await expect(status(page)).toContainText('Verifying');
    const [{ order_id: orderId }] = await sql('SELECT order_id FROM payments WHERE user_id = $1', [user.id]);
    await chargeInPayPal(orderId);

    const recover = async (...flags: string[]) => (await promisify(execFile)(
        process.execPath, ['scripts/reconcile-paypal.mjs', orderId, ...flags],
        { env: {
            ...process.env, NEXT_PUBLIC_SUPABASE_URL: DATABASE_URL, SUPABASE_SERVICE_ROLE_KEY: SERVICE_KEY,
            PAYPAL_ENV: 'sandbox', PAYPAL_CLIENT_ID: 'test-client', PAYPAL_CLIENT_SECRET: 'test-secret', PAYPAL_TEST_API_URL: PAYPAL_URL,
        } })).stdout;
    const activeRows = () => sql("SELECT plan_key FROM subscriptions WHERE user_id = $1 AND status = 'active'", [user.id]);

    const preview = await recover();
    expect(preview).toContain('Mode: dry run');
    expect(await activeRows()).toEqual([]);
    await recover('--apply');
    expect(await activeRows()).toEqual([{ plan_key: 'pro' }]);
    await recover('--apply');
    expect(await sql('SELECT id FROM plan_change_history WHERE user_id = $1', [user.id])).toHaveLength(1);

    await page.goto('/profile');
    await expect(page.getByRole('main').getByText('PRO', { exact: true })).toBeVisible();
});
