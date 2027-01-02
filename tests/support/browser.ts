import { randomUUID } from 'node:crypto';
import { test as base, expect, type BrowserContext, type Page } from '@playwright/test';
import { SESSION_COOKIE, signSession } from '../../app/lib/session-token';
import { APP_URL, DATABASE_URL, NETWORK_URL, PAYPAL_URL, SERVICE_KEY } from './ports';

process.env.SUPABASE_SERVICE_ROLE_KEY = SERVICE_KEY;
delete process.env.SESSION_SECRET;

async function call(url: string, body: unknown) {
    const res = await fetch(url, { method: 'POST', body: JSON.stringify(body) });
    if (!res.ok) throw new Error(await res.text());
    return res.json();
}
export const sql = (query: string, params: unknown[] = []) => call(`${DATABASE_URL}/_test/sql`, { sql: query, params });
export const setCaptureMode = (userId: string, mode: string) => call(`${PAYPAL_URL}/_test/mode`, { userId, mode });
export const chargeInPayPal = (orderId: string) => call(`${PAYPAL_URL}/_test/charge`, orderId);
export const chargesOf = async (userId: string): Promise<string[]> => {
    const orders = await sql('SELECT order_id FROM payments WHERE user_id = $1', [userId]);
    const all: string[] = await call(`${PAYPAL_URL}/_test/charges`, null);
    return all.filter((id) => orders.some((order: { order_id: string }) => order.order_id === id));
};
/** Creates or changes a repository in the fake GitHub, and returns its current state. */
export const fakeRepo = (name: string, options: object = {}, files?: Record<string, string>) => call(`${NETWORK_URL}/_test/repo`, { name, files, options });
export const pushTo = (name: string, files: Record<string, string | null>): Promise<{ before: string; after: string }> => call(`${NETWORK_URL}/_test/push`, { name, files });
export const finishPull = (name: string, number: number, how: 'merged' | 'closed'): Promise<{ after: string }> => call(`${NETWORK_URL}/_test/finish`, { name, number, how });
export const connectGitHub = (userId: string) => sql(
    "INSERT INTO github_identities (user_id, github_user_id, username, access_token) VALUES ($1, $1, 'octocat', 'gho_fictional')", [userId]);

export async function sendWebhook(type: string, orderId: string) {
    const event = await call(`${PAYPAL_URL}/_test/webhook`, { type, orderId });
    return fetch(`${APP_URL}/api/webhooks/paypal`, {
        method: 'POST', body: JSON.stringify(event),
        headers: {
            'paypal-auth-algo': 'a', 'paypal-cert-url': 'b', 'paypal-transmission-id': 'c',
            'paypal-transmission-sig': 'valid', 'paypal-transmission-time': 'd',
        },
    });
}

/** Stands in for PayPal's checkout script: a Pay button that approves, and a Cancel button. */
const FAKE_SDK = `window.paypal = { Buttons: (o) => ({ close: async () => {}, render: async (el) => {
  const add = (text, run) => { const b = document.createElement('button'); b.textContent = text; b.onclick = run; el.append(b); };
  el.style.background = '#ffc439';
  add('Pay with PayPal', async () => { try { const orderID = await o.createOrder(); await window.testApprove(orderID); await o.onApprove({ orderID }); } catch (e) { o.onError(e); } });
  add('Cancel in PayPal', async () => { try { await o.createOrder(); o.onCancel({}); } catch (e) { o.onError(e); } });
} }) };`;

export type User = { id: string; signIn: () => Promise<void>; signOut: () => Promise<void> };

async function createUser(context: BrowserContext, plan: string | null, endsAt: string | null = null): Promise<User> {
    const id = randomUUID();
    await sql('INSERT INTO profiles (id, email, full_name, subscription_plan) VALUES ($1, $2, $3, $4)',
        [id, `${id}@example.test`, 'Test Person', plan ?? 'free']);
    if (plan) await sql("INSERT INTO subscriptions (user_id, plan_key, status, started_at, ends_at) VALUES ($1, $2, 'active', now(), $3)", [id, plan, endsAt]);
    const user = {
        id,
        signIn: () => context.addCookies([{
            name: SESSION_COOKIE, url: APP_URL, httpOnly: true, sameSite: 'Lax' as const,
            value: signSession({ userId: id, email: `${id.slice(0, 8)}@example.test`, fullName: 'Test Person' }),
        }]),
        signOut: () => context.clearCookies(),
    };
    await user.signIn();
    return user;
}

export const test = base.extend<{
    newUser: (plan?: string | null, endsAt?: string | null) => Promise<User>;
    pageErrors: string[];
}>({
    context: async ({ context }, provide) => {
        await context.route('https://www.paypal.com/sdk/js**', (route) => route.fulfill({ contentType: 'text/javascript', body: FAKE_SDK }));
        await context.route(/vercel-scripts|_vercel|googletagmanager|googlesyndication/, (route) => route.abort());
        await context.exposeFunction('testApprove', (orderId: string) => call(`${PAYPAL_URL}/_test/approve`, orderId));
        await provide(context);
    },
    newUser: async ({ context }, provide) => provide((plan = null, endsAt = null) => createUser(context, plan, endsAt)),
    pageErrors: [async ({ page }, provide) => {
        const errors: string[] = [];
        page.on('pageerror', (error) => errors.push(error.message));
        await provide(errors);
        expect(errors, 'uncaught errors in the page').toEqual([]);
    }, { auto: true }],
});

export { expect };
export const status = (page: Page) => page.getByTestId('payment-status');

export async function openCheckout(page: Page, planName: string) {
    await page.goto('/pricing');
    await page.getByRole('button', { name: `Choose ${planName}`, exact: true }).click();
    await expect(page.getByRole('button', { name: 'Pay with PayPal' })).toBeVisible();
}
export const pay = (page: Page) => page.getByRole('button', { name: 'Pay with PayPal' }).click();
