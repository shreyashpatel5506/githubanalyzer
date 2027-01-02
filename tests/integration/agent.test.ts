import { beforeEach, describe, expect, it, vi } from 'vitest';
import { POST as agentWorker } from '@/app/api/workers/agent/route';
import { operations, setupFixtureRepo, shop, uses } from '../support/fix-pr';
import { activate, act, agentRow, deliver, jobs, pushBug, state, turnOn, work } from '../support/agent';
import { ALICE, BOB, db, post, rows, signIn } from '../support/harness';
import { network } from '../support/fix-pr';

/** The tests start the worker themselves, so they decide when it runs. */
vi.mock('next/server', async (load) => ({ ...(await load<typeof import('next/server')>()), after: () => undefined }));

setupFixtureRepo();
beforeEach(turnOn);

describe('from a push to one pull request', () => {
    it('reviews a repeated push once, prepares one change, and a double approval opens one pull request', async () => {
        await activate();
        const { after } = pushBug();
        expect(await Promise.all([deliver(after), deliver(after), deliver(after)])).toEqual(expect.arrayContaining([{ status: 202, queued: true }]));
        await Promise.all([work(), work()]);
        const { inbox, health } = await state();
        expect(inbox).toHaveLength(1);
        expect(inbox[0]).toMatchObject({ outcome: 'fix_ready', reviewedSha: after, current: true, finding: { file: 'src/last.ts', line: 2 } });
        expect(inbox[0].preview!.lines.filter(({ kind }) => kind !== 'same')).toHaveLength(2);
        expect(health.state).toBe('watching');
        expect([shop.prompts.length, shop.writes.length, (await jobs()).length]).toEqual([1, 0, 2]);

        const approve = () => act('decide', { jobId: inbox[0].jobId, decision: 'approved', previewId: inbox[0].preview!.id });
        const answers = await Promise.all([approve(), approve()]);
        expect(answers.some(({ status }) => status === 200)).toBe(true);
        expect((await approve()).result).toMatchObject({ alreadyExisted: true });
        expect([shop.pulls.length, shop.writes.length, await uses()]).toEqual([1, 3, 1]);

        // After the merge, the next push shows that the fix worked.
        const merged = network.finish('fixture/shop', 1, 'merged');
        await deliver(merged.after);
        await work();
        expect((await operations())[0]).toMatchObject({ pr_state: 'merged', verification: 'verified' });
        expect((await state()).inbox).toEqual([]);
    });

    it('stays quiet and asks no AI when the push brings no problem', async () => {
        await activate();
        await deliver(network.push('fixture/shop', { 'src/extra.ts': 'export const one = 1;\n' }).after);
        await work();
        expect((await jobs()).at(-1)).toMatchObject({ status: 'done', outcome: 'no_change' });
        expect([(await state()).inbox.length, shop.prompts.length, shop.writes.length]).toEqual([0, 0, 0]);
    });

    it('covers fast pushes with one review, and keeps an unanswered problem after a later clean push', async () => {
        await activate();
        const first = pushBug().after;
        const second = network.push('fixture/shop', { 'src/extra.ts': 'export const one = 1;\n' }).after;
        await deliver(first);
        await deliver(second);
        await work();
        expect((await jobs()).slice(1).map(({ status }) => status).sort()).toEqual(['done', 'superseded']);
        expect((await state()).inbox).toHaveLength(1);
        await deliver(network.push('fixture/shop', { 'src/extra.ts': 'export const two = 2;\n' }).after);
        await work();
        const { inbox } = await state();
        expect(inbox).toHaveLength(1);
        expect(inbox[0]).toMatchObject({ outcome: 'fix_ready', current: true });
        expect(shop.prompts).toHaveLength(1);
    });

    it('with "review only" shows the problem and prepares nothing', async () => {
        await activate('review');
        await deliver(pushBug().after);
        await work();
        expect((await state()).inbox[0]).toMatchObject({ outcome: 'issue', preview: null });
        expect(shop.prompts).toHaveLength(0);
    });
});

describe('messages it must not trust', () => {
    it('refuses wrong signatures, another agent\'s secret, and messages about another repository', async () => {
        await activate();
        const { after } = pushBug();
        expect((await deliver(after, { secret: 'wrong' })).status).toBe(401);
        expect((await deliver(after, { agentId: '33333333-3333-4333-8333-333333333333', secret: 'x' })).status).toBe(401);
        expect(await deliver(after, { repository: 'other' })).toMatchObject({ queued: false });
        expect(await deliver(after, { ref: 'refs/heads/claritycode/bug-fix-1' })).toMatchObject({ queued: false });
        expect(await deliver('not-a-commit')).toMatchObject({ queued: false });
        expect(await jobs()).toHaveLength(1);
        expect((await agentWorker(post('/x', { agentId: (await agentRow()).id }, { authorization: 'Bearer wrong' }))).status).toBe(401);
    });

    it('another person cannot see or answer the inbox', async () => {
        await activate();
        await deliver(pushBug().after);
        await work();
        const [item] = (await state()).inbox;
        await signIn(BOB);
        expect(await state()).toMatchObject({ agent: null, inbox: [], setup: null, history: [] });
        expect((await act('decide', { jobId: item.jobId, decision: 'approved', previewId: item.preview!.id })).status).toBe(404);
        expect(shop.writes).toEqual([]);
    });
});

describe('nothing is written when it should not be', () => {
    const waiting = async () => { await activate(); await deliver(pushBug().after); await work(); return (await state()).inbox[0]; };
    const approve = (item: Awaited<ReturnType<typeof waiting>>) => act('decide', { jobId: item.jobId, decision: 'approved', previewId: item.preview!.id });

    it('a newer commit makes the approval out of date', async () => {
        const item = await waiting();
        network.push('fixture/shop', { 'src/extra.ts': 'export const one = 1;\n' });
        expect(await approve(item)).toMatchObject({ status: 409, code: 'STALE' });
        expect((await state()).inbox).toEqual([]);
        expect(shop.writes).toEqual([]);
    });
    it('another change than the one that was shown', async () => {
        const item = await waiting();
        expect(await act('decide', { jobId: item.jobId, decision: 'approved', previewId: 'other' })).toMatchObject({ status: 409, code: 'REVIEW_FIRST' });
        expect(shop.writes).toEqual([]);
    });
    it('a plan that ended stops approval and reviews', async () => {
        const item = await waiting();
        await db.query("UPDATE subscriptions SET ends_at = now() - interval '1 minute' WHERE user_id = $1", [ALICE]);
        expect((await approve(item)).status).toBe(403);
        await deliver(network.push('fixture/shop', { 'src/extra.ts': 'export const one = 1;\n' }).after);
        await work();
        expect(await agentRow()).toMatchObject({ status: 'paused', status_reason: 'plan_ended' });
        expect(shop.writes).toEqual([]);
    });
    it('access that was taken away', async () => {
        const item = await waiting();
        shop.failure = 'token';
        expect((await approve(item)).status).toBe(403);
        await deliver('a'.repeat(40));
        await work();
        expect(await agentRow()).toMatchObject({ status: 'paused', status_reason: 'access_revoked' });
        expect(shop.writes).toEqual([]);
    });
    it('pause and disconnect stop new reviews, and disconnect refuses messages', async () => {
        await activate();
        await act('pause');
        expect(await deliver(pushBug().after)).toMatchObject({ queued: false });
        expect(await work()).toBe(0);
        expect((await state()).health.state).toBe('paused');
        // Resume reviews what was missed.
        await act('resume');
        await work();
        expect((await state()).inbox).toHaveLength(1);
        await act('disconnect');
        expect((await deliver('a'.repeat(40))).status).toBe(410);
        expect((await state()).agent).toBeNull();
        expect(shop.writes).toEqual([]);
    });
    it('"Not an issue" and "Dismiss" only answer the item', async () => {
        const item = await waiting();
        await act('decide', { jobId: item.jobId, decision: 'not_an_issue' });
        expect((await state()).inbox).toEqual([]);
        expect(await rows('SELECT feedback FROM tracked_findings WHERE id = $1', [item.finding.trackId])).toEqual([{ feedback: 'not_an_issue' }]);
        expect(shop.writes).toEqual([]);
    });
});

describe('when something breaks', () => {
    it('an AI outage still shows the problem, without a made-up change', async () => {
        await activate();
        shop.ai = 'down';
        await deliver(pushBug().after);
        await work();
        const [item] = (await state()).inbox;
        expect(item).toMatchObject({ outcome: 'issue', preview: null });
        expect(item.note).toContain('No change was prepared');
    });
    it('a stopped server is tried again, at most three times, and the good review stays', async () => {
        await activate();
        await deliver(pushBug().after);
        for (const attempt of [1, 2, 3]) {
            await db.query("UPDATE agent_jobs SET status = 'running', attempts = $1, claimed_at = now() - interval '1 hour' WHERE status IN ('queued', 'running', 'failed')", [attempt]);
            if (attempt === 1) {
                await work();
                expect((await state()).inbox).toHaveLength(1);
                await db.query("UPDATE agent_jobs SET status = 'running' WHERE outcome = 'fix_ready'");
            }
        }
        expect(await work()).toBe(0);
        expect((await jobs()).at(-1)).toMatchObject({ status: 'failed' });
    });
    it('the monthly limit stops it before it scans', async () => {
        await activate();
        process.env.AGENT_MAX_REVIEWS_PER_MONTH = '0';
        await deliver(pushBug().after);
        await work();
        delete process.env.AGENT_MAX_REVIEWS_PER_MONTH;
        expect(await agentRow()).toMatchObject({ status: 'paused', status_reason: 'budget' });
        expect((await jobs()).at(-1)?.scan_id).toBeNull();
    });
    it('says "Setup required" until GitHub has reached us, and does nothing when switched off', async () => {
        expect((await activate()).health.state).toBe('setup');
        expect((await state()).health.text).toContain('Setup required');
        process.env.REVIEW_AGENT_ENABLED = 'false';
        expect((await deliver('a'.repeat(40))).status).toBe(404);
        expect(await act('run')).toMatchObject({ status: 403, code: 'AGENT_OFF' });
    });
});

it('a person without a paid plan cannot turn it on', async () => {
    await db.query('DELETE FROM subscriptions WHERE user_id = $1', [ALICE]);
    expect(await act('activate', { branch: 'main', mode: 'prepare' })).toMatchObject({ status: 403, code: 'PLAN_REQUIRED' });
});
