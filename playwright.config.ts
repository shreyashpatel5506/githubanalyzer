import './tests/support/network-guard.mjs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { defineConfig } from '@playwright/test';
import { APP_URL, DATABASE_URL, NETWORK_URL, PAYPAL_URL, SERVICE_KEY } from './tests/support/ports';

/**
 * Runs the real app against a local PostgreSQL and a fake PayPal. No real
 * account, key or payment is used. Uses installed Chrome (set PW_CHANNEL=msedge for Edge).
 */
export default defineConfig({
    testDir: 'tests/e2e',
    fullyParallel: true,
    workers: 6,
    timeout: 60_000,
    expect: { timeout: 15_000 },
    reporter: 'list',
    use: { baseURL: APP_URL, channel: process.env.PW_CHANNEL || 'chrome', trace: 'off',
        // Chrome can only find this computer.
        launchOptions: { slowMo: Number(process.env.SLOW) || 0, args: ['--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE localhost , EXCLUDE 127.0.0.1'] } },
    webServer: [
        {
            command: 'node --import ./scripts/ts-loader.mjs tests/support/server.ts',
            port: Number(new URL(PAYPAL_URL).port),
            reuseExistingServer: !!process.env.PW_REUSE,
        },
        {
            command: 'npx next dev -p 3100',
            url: `${APP_URL}/pricing`,
            timeout: 120_000,
            reuseExistingServer: !!process.env.PW_REUSE,
            env: {
                NODE_OPTIONS: `--import ${pathToFileURL(resolve('tests/support/fake-network.mjs'))}`,
                NEXT_FONT_GOOGLE_MOCKED_RESPONSES: resolve('tests/support/google-fonts.js'),
                REVIEW_AGENT_ENABLED: 'true', MEASURE_ENABLED: 'true',
                FAKE_NETWORK_URL: NETWORK_URL, GROQ_BASE_URL: `${NETWORK_URL}/ai`,
                NEXT_PUBLIC_APP_URL: APP_URL,
                NEXT_PUBLIC_SUPABASE_URL: DATABASE_URL,
                NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: 'test-publishable-key',
                SUPABASE_SERVICE_ROLE_KEY: SERVICE_KEY,
                SESSION_SECRET: '',
                PAYPAL_ENV: 'sandbox', PAYPAL_CLIENT_ID: 'test-client', PAYPAL_CLIENT_SECRET: 'test-secret',
                PAYPAL_WEBHOOK_ID: 'TEST-WEBHOOK', PAYPAL_MERCHANT_ID: '',
                PAYPAL_TEST_API_URL: PAYPAL_URL,
                GROQ_API_KEY: 'fake-key-for-the-local-fake', GROQ_API_KEY_1: '', GROQ_API_KEY_2: '', GEMINI_API_KEY: '', OPENAI_KEYS: '', GITHUB_TOKEN: '',
            },
        },
    ],
});
