import type { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, beforeEach, vi } from 'vitest';
import { jar } from './cookies';
import { clearDatabase, createDatabase, startDatabaseServer, type DatabaseServer } from './database';
import { FakePayPal } from './paypal';

export const ALICE = '11111111-1111-4111-8111-111111111111';
export const BOB = '22222222-2222-4222-8222-222222222222';

export const paypal = new FakePayPal();
export let db: PGlite;
export let database: DatabaseServer;

/** Starts a real database and a fake PayPal for one test file. */
export function setupBackend() {
    beforeAll(async () => {
        db = await createDatabase();
        database = await startDatabaseServer(db);
        await paypal.start();
        Object.assign(process.env, {
            NEXT_PUBLIC_SUPABASE_URL: database.url,
            NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: 'test-publishable-key',
            SUPABASE_SERVICE_ROLE_KEY: 'test-service-role-key',
            PAYPAL_ENV: 'sandbox', PAYPAL_CLIENT_ID: 'test-client', PAYPAL_CLIENT_SECRET: 'test-secret',
            PAYPAL_WEBHOOK_ID: 'TEST-WEBHOOK', PAYPAL_TEST_API_URL: paypal.url,
        });
    });
    beforeEach(async () => {
        database.failWhen = null;
        paypal.reset();
        jar.clear();
        delete process.env.PAYPAL_MERCHANT_ID;
        await clearDatabase(db);
        await addUser(ALICE, 'alice@example.test');
        await addUser(BOB, 'bob@example.test');
        if (!process.env.SHOW_ERRORS) vi.spyOn(console, 'error').mockImplementation(() => undefined);
    });
    afterAll(async () => {
        database.server.close();
        paypal.stop();
        await db.close();
    });
}

export async function addUser(id: string, email: string) {
    await db.query('INSERT INTO profiles (id, email, full_name) VALUES ($1, $2, $3)', [id, email, email.split('@')[0]]);
}

export async function signIn(userId: string | null) {
    jar.clear();
    if (!userId) return;
    const { signSession, SESSION_COOKIE } = await import('@/app/lib/session-token');
    jar.set(SESSION_COOKIE, signSession({ userId, email: `${userId.slice(0, 4)}@example.test` }));
}

export const setCookie = (name: string, value: string) => void jar.set(name, value);

export async function rows<T = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T[]> {
    return (await db.query<T>(sql, params)).rows;
}

export function post(path: string, body: unknown, headers: Record<string, string> = {}): Request {
    return new Request(`http://localhost:3000${path}`, {
        method: 'POST', body: typeof body === 'string' ? body : JSON.stringify(body),
        headers: { 'Content-Type': 'application/json', ...headers },
    });
}
