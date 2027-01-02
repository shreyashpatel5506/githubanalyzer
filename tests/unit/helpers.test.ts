import { afterEach, describe, expect, it, vi } from 'vitest';
import { extractScore, extractSection, parseAiJson, parseAiList, parseBullets, parseFixPlan } from '@/app/lib/ai-findings';
import { appUrl, safeNextPath } from '@/app/lib/app-url';
import { currentPeriod, hasFeatureAccess } from '@/app/lib/billing';
import { getOwner, isPayPalId, orderReference, periodDaysOf, toCents } from '@/app/lib/payments';
import { getPayPalBaseUrl } from '@/app/lib/paypal';
import { PLAN_PRICES, canBuyPlan, formatPrice, isPlanKey, planRank } from '@/app/lib/plans';
import { addDetails, type NormalizedFinding } from '@/app/lib/repo-analysis';
import { signSession, verifySession } from '@/app/lib/session-token';

afterEach(() => vi.unstubAllEnvs());

describe('plans', () => {
    it('keeps the approved prices', () => {
        expect(PLAN_PRICES).toEqual({ free: 0, pro: 3, pro_plus: 6 });
        expect([formatPrice('free'), formatPrice('pro'), formatPrice('pro_plus')]).toEqual(['$0', '$3', '$6']);
    });
    it('ranks and validates plans', () => {
        expect(planRank('pro_plus')).toBeGreaterThan(planRank('pro'));
        expect(isPlanKey('toString')).toBe(false);
        expect(hasFeatureAccess('unknown', 'bug_detection')).toBe(false);
        expect(hasFeatureAccess('pro', 'bug_detection')).toBe(true);
    });
});

describe('payment helpers', () => {
    it('reads the owner from the capture or the purchase unit', () => {
        expect(getOwner({ purchase_units: [{ payments: { captures: [{ custom_id: 'u1:pro' }] } }] })).toEqual({ userId: 'u1', planKey: 'pro' });
        expect(getOwner({ purchase_units: [{ custom_id: 'u1:pro_plus' }] })).toEqual({ userId: 'u1', planKey: 'pro_plus' });
        for (const custom_id of ['u1:free', 'u1', ':pro', '']) expect(getOwner({ purchase_units: [{ custom_id }] })).toBeNull();
    });
    it('compares money in whole cents', () => {
        expect(toCents('0.20')).toBe(20);
        expect(toCents('19.99')).toBe(1999);
        for (const value of ['', '-1', '1e3', '0.200', null, 'abc']) expect(toCents(value)).toBeNull();
    });
    it('accepts only PayPal shaped IDs', () => {
        expect(isPayPalId('5O190127TN364715T')).toBe(true);
        for (const id of ['short', '../../v1/oauth2', 'a'.repeat(17), 17, null]) expect(isPayPalId(id)).toBe(false);
    });
    it('an order keeps the terms it was sold with', () => {
        const days = (reference_id?: string) => periodDaysOf({ purchase_units: [{ reference_id }] });
        expect(days(orderReference('pro'))).toBe(30);
        expect(days(orderReference('pro_plus'))).toBe(30);
        for (const old of ['plan_pro', 'plan_pro_plus', 'default', undefined]) expect(days(old)).toBeNull();
    });

    it('the current plan can be bought again only in its last 7 days', () => {
        const inDays = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString();
        expect(canBuyPlan({ plan: 'free', endsAt: null }, 'pro')).toBe(true);
        expect(canBuyPlan({ plan: 'pro', endsAt: inDays(20) }, 'pro_plus')).toBe(true);
        expect(canBuyPlan({ plan: 'pro', endsAt: inDays(20) }, 'pro')).toBe(false);
        expect(canBuyPlan({ plan: 'pro', endsAt: inDays(6) }, 'pro')).toBe(true);
        expect(canBuyPlan({ plan: 'pro', endsAt: null }, 'pro')).toBe(false);
        expect(canBuyPlan({ plan: 'pro_plus', endsAt: inDays(1) }, 'pro')).toBe(false);
    });
});

describe('PayPal address', () => {
    it('ignores the test address in production', () => {
        vi.stubEnv('PAYPAL_TEST_API_URL', 'http://127.0.0.1:1');
        expect(getPayPalBaseUrl()).toBe('http://127.0.0.1:1');
        vi.stubEnv('NODE_ENV', 'production');
        vi.stubEnv('PAYPAL_ENV', 'live');
        expect(getPayPalBaseUrl()).toBe('https://api-m.paypal.com');
    });
});

describe('sessions and URLs', () => {
    it('rejects changed and foreign session tokens', () => {
        vi.stubEnv('SESSION_SECRET', 'one');
        const token = signSession({ userId: 'u1', email: 'a@example.test' });
        expect(verifySession(token)).toMatchObject({ userId: 'u1' });
        expect(verifySession(`${token}x`)).toBeNull();
        vi.stubEnv('SESSION_SECRET', 'two');
        expect(verifySession(token)).toBeNull();
    });
    it('never sends production users to localhost', () => {
        const req = new Request('https://app.example.test/api/x');
        expect(appUrl(req)).toBe('https://app.example.test');
        vi.stubEnv('NODE_ENV', 'production');
        vi.stubEnv('NEXT_PUBLIC_APP_URL', 'http://localhost:3000');
        expect(appUrl(req)).toBe('https://app.example.test');
    });
    it('uses calendar months for usage', () => {
        expect(currentPeriod(new Date('2026-12-26T10:00:00Z'))).toEqual({ period_start: '2026-12-01', period_end: '2027-01-01' });
    });
});

describe('AI answers', () => {
    it('reads JSON with or without code fences', () => {
        expect(parseAiJson('Here:\n```json\n[{"a":1}]\n```\nDone')).toEqual([{ a: 1 }]);
        expect(parseAiJson('{"a":1}')).toEqual({ a: 1 });
        expect(parseAiJson('sorry')).toBeNull();
        expect(() => parseAiList('sorry')).toThrow('unreadable');
    });
    it('reads sections, scores, bullets and the fix plan', () => {
        const text = '## High-Impact Improvements (No Feature Cuts)\n- **Tests**: add them\n- **Docs:** write\n\n## Health Scores (0–10)\n**Consistency:** 8/10\nOpen Source: 3\n## Plan\nHour 0–6 (Critical)';
        expect(parseBullets(extractSection(text, 'High-Impact Improvements (No Feature Cuts)'))).toEqual([
            { title: 'Tests', description: 'add them' }, { title: 'Docs', description: 'write' }]);
        const scores = extractSection(text, 'Health Scores');
        expect([extractScore(scores, 'Consistency'), extractScore(scores, 'Open Source'), extractScore(scores, 'Branding')]).toEqual([8, 3, null]);
        expect(parseFixPlan(extractSection(text, 'Plan'))[0].phase).toBe('0–6');
    });
    it('adds file and line to stored security findings', () => {
        const base = { severity: 'high', suggestedFix: 'x', source: 'db', rule: '', traceable: false } as const;
        const row: NormalizedFinding = { ...base, id: 'db-1', fileName: 'unknown', line: 1, explanation: 'eval used' };
        const stored: NormalizedFinding = { ...base, id: 's', fileName: 'a.ts', line: 9, explanation: 'eval used' };
        expect(addDetails([row], [stored])).toMatchObject([{ id: 'db-1', fileName: 'a.ts', line: 9 }]);
        expect(addDetails([row], [])).toEqual([row]);
        // Two findings with the same text in one file keep their own line, in any order.
        const twins: NormalizedFinding[] = [3, 9].map((line) => ({ ...stored, id: `db-${line}`, line, traceable: true }));
        const rows = [9, 3].map((line) => ({ ...row, id: `db-${line}`, fileName: 'a.ts' }));
        expect(addDetails(rows, twins).map(({ id, line }) => [id, line])).toEqual([['db-9', 9], ['db-3', 3]]);
    });
});

describe('sign-in return path', () => {
    it('stays inside the app', () => {
        for (const path of ['/repos/octocat/http-server', '/repos', '/?user=https']) expect(safeNextPath(path)).toBe(path);
        for (const path of [null, '', 'repos', '//evil.test', '/\\evil.test', '/https:evil.test', '/x?u=https://evil.test']) expect(safeNextPath(path)).toBe('/repos');
    });
});
