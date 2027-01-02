import { describe, expect, it } from 'vitest';
import { DELETE as disconnect, GET as github } from '@/app/api/account/github/route';
import { GET as account } from '@/app/api/account/route';
import { POST as measure } from '@/app/api/measure/route';
import { POST as feedback } from '@/app/api/repos/[owner]/[repo]/review/feedback/route';
import { GET as review } from '@/app/api/repos/[owner]/[repo]/review/route';
import { GET as summary } from '@/app/api/repos/[owner]/[repo]/review/summary/route';
import { GET as reviews } from '@/app/api/reviews/route';
import { all, at, create, json, network, preview, runScan, scanId, setupFixtureRepo } from '../support/fix-pr';
import { ALICE, BOB, db, post, rows, signIn } from '../support/harness';

setupFixtureRepo();
const url = (query = '') => new Request(`http://localhost:3000/x${query}`);
const workspace = async (query = '') => (await json(review(url(query), at('shop')))).workspace;
const trackOf = async (user = ALICE) => (await rows<{ id: string }>("SELECT id FROM tracked_findings WHERE user_id = $1 AND file_path = 'src/mail.ts'", [user]))[0].id;
const answer = (trackId: string, value: string | null) => json(feedback(post('/x', { trackId, feedback: value }), at('shop')));
const endPlan = (user = ALICE) => db.query("UPDATE subscriptions SET ends_at = now() - interval '1 minute' WHERE user_id = $1", [user]);

describe('who may see what', () => {
    it('a guest sees nothing', async () => {
        await signIn(null);
        const calls = [review(url(), at('shop')), summary(url(), at('shop')), reviews(url()), account(), github(), feedback(post('/x', {}), at('shop'))];
        expect((await Promise.all(calls)).map(({ status }) => status)).toEqual([401, 401, 401, 401, 401, 401]);
    });
    it('another account sees none of the findings and cannot answer them', async () => {
        await signIn(BOB);
        expect(await workspace()).toMatchObject({ scan: null, findings: [], earlier: [], openPullRequests: 0 });
        expect((await json(summary(url(), at('shop')))).summary).toBeNull();
        expect((await answer(await trackOf(), 'useful')).status).toBe(404);
        expect((await json(reviews(url()))).report).toMatchObject({ revisions: [], open: [] });
    });
    it('Free gets numbers for locked findings, and no rule, file or line anywhere', async () => {
        await endPlan();
        const answers = JSON.stringify([await workspace(), await json(summary(url(), at('shop'))), await json(reviews(url())), await json(reviews(url('?active=1'))), await json(account())]);
        expect((await workspace()).locked).toMatchObject({ bugs: 3, security: 0 });
        for (const secret of ['src/orders.ts', 'src/mail.ts', 'EMPTY_CATCH', 'AWAIT_IN_LOOP', 'Hides an error']) expect(answers).not.toContain(secret);
        expect((await answer(await trackOf(), 'useful')).status).toBe(404);
    });
    it('refuses a branch name that is not one', async () => {
        expect((await json(review(url('?branch=../x'), at('shop')))).status).toBe(400);
        expect(await workspace('?branch=other')).toMatchObject({ scan: null });
    });
});

it('puts real problems first, never more than three, and does not fill up with weak ones', async () => {
    const { findings } = await workspace();
    expect(findings.map(({ priority, needsContext }: { priority: boolean; needsContext: boolean }) => [priority, needsContext])).toEqual([[true, false], [true, false], [false, true]]);
    network.push('fixture/shop', Object.fromEntries([1, 2, 3].map((number) => [`src/${number}.ts`, 'export function last(items: string[]) {\n  return items[items.length];\n}\n'])));
    await runScan();
    expect((await workspace()).findings.filter(({ priority }: { priority: boolean }) => priority)).toHaveLength(3);
});

it('an answer is saved and can be taken back', async () => {
    const id = await trackOf();
    await answer(id, 'not_an_issue');
    const find = async () => (await workspace()).findings.find(({ trackId }: { trackId: string }) => trackId === id);
    expect(await find()).toMatchObject({ feedback: 'not_an_issue', priority: false });
    await answer(id, null);
    expect(await find()).toMatchObject({ feedback: null, priority: true });
    expect((await answer(id, 'wrong')).status).toBe(400);
});

it('the period counts a revision and a pull request once, however often they are seen', async () => {
    const { preview: change } = await preview(scanId, all.A.id);
    await create(scanId, all.A.id, change.id);
    await create(scanId, all.A.id, change.id);
    await runScan();
    await runScan();
    expect((await json(summary(url(), at('shop')))).summary.text).toContain('Of these, 1 has a pull request that is not merged yet.');
    const { report } = await json(reviews(url()));
    expect([report.revisions.length, report.opened.length, report.merged.length, report.found.length]).toEqual([1, 1, 0, 0]);
    expect(report.unchanged).toEqual(['fixture/shop']);
});

it('says exactly when the plan ends and what renewing gives', async () => {
    expect((await json(account())).renewal).toEqual({ kind: 'no_end' });
    await db.query("UPDATE subscriptions SET ends_at = now() + interval '20 days' WHERE user_id = $1", [ALICE]);
    expect((await json(account())).renewal).toMatchObject({ kind: 'running' });
    await db.query("UPDATE subscriptions SET ends_at = now() + interval '5 days' WHERE user_id = $1", [ALICE]);
    const { renewal } = await json(account());
    expect(renewal).toMatchObject({ kind: 'renew', plan: 'pro' });
    expect(new Date(renewal.until).getTime() - new Date(renewal.endsAt).getTime()).toBe(30 * 86_400_000);
    await endPlan();
    expect(await json(account())).toMatchObject({ plan: 'free', renewal: { kind: 'reactivate', plan: 'pro' } });
});

it('disconnecting GitHub deletes the key and keeps the reviews', async () => {
    expect(await json(github())).toMatchObject({ connected: true, username: 'octocat' });
    await disconnect();
    expect(await json(github())).toMatchObject({ connected: false });
    expect(await rows('SELECT 1 FROM github_identities WHERE user_id = $1', [BOB])).toHaveLength(1);
    expect((await workspace()).findings).toHaveLength(3);
});

it('counts finished samples only when counting is turned on', async () => {
    const send = () => measure(post('/x', { name: 'sample_finished' }));
    const total = async () => (await rows<{ count: number }>('SELECT count FROM daily_counts'))[0]?.count ?? 0;
    await send();
    expect(await total()).toBe(0);
    process.env.MEASURE_ENABLED = 'true';
    await send();
    await send();
    await measure(post('/x', { name: 'other' }));
    delete process.env.MEASURE_ENABLED;
    expect(await total()).toBe(2);
});

it('measures the pilot from saved records, each person once', async () => {
    const step = async (name: string) => (await rows<{ step: string; reached: string; out_of: string }>("SELECT * FROM pilot_metrics(now() - interval '1 day', now() + interval '1 day') WHERE step = $1", [name])).map(({ reached, out_of }) => [Number(reached), Number(out_of)])[0];
    expect(await step('first scan')).toEqual([1, 2]);
    expect(await step('came back for another revision')).toEqual([0, 1]);
    await runScan();
    expect(await step('came back for another revision')).toEqual([0, 1]);
    network.push('fixture/shop', { 'src/extra.ts': 'export const one = 1;\n' });
    await runScan();
    await answer(await trackOf(), 'useful');
    expect([await step('came back for another revision'), await step('useful finding')]).toEqual([[1, 1], [1, 1]]);
    for (const order of ['ORDER-1', 'ORDER-2']) {
        await db.query("INSERT INTO payments (user_id, plan_key, expected_amount, order_id, status, outcome, fulfilled_at) VALUES ($1, 'pro', 3, $2, 'completed', 'extended', now())", [ALICE, order]);
    }
    expect([await step('paid'), await step('paid again')]).toEqual([[1, 1], [1, 1]]);
});
