import { describe, expect, it } from 'vitest';
import { GET as bugsRoute } from '@/app/api/repos/[owner]/[repo]/bugs/route';
import { GET as securityRoute } from '@/app/api/repos/[owner]/[repo]/security/route';
import { POST as createRoute } from '@/app/api/repos/[owner]/[repo]/pr/create/route';
import { POST as previewRoute } from '@/app/api/repos/[owner]/[repo]/pr/preview/route';
import { POST as generateReadme } from '@/app/api/readme/generate/route';
import { AI_CLIENT } from '@/app/lib/ai/models';
import { all, at, bugs, create, get, json, network, operations, preview, runScan, scanId, setupFixtureRepo, shop, useRepo, uses, addPlan } from '../support/fix-pr';
import { FIXTURE } from '../support/github';
import { ALICE, BOB, database, db, post, signIn } from '../support/harness';

setupFixtureRepo();

describe('refused before anything is written', () => {
    const nothingWritten = async () => expect([shop.writes, shop.pulls, await uses()]).toEqual([[], [], 0]);

    it('no selection', async () => {
        for (const body of [{}, { type: 'bug' }, { type: 'bug', scanId }, { type: 'bug', scanId, issueId: '' }, { type: 'bug', scanId, issueId: 0 }, { type: 'toString', scanId, issueId: all.B.id }]) {
            expect(await json(createRoute(post('/x', body), at('shop')))).toMatchObject({ status: 400, code: 'NO_FINDING' });
            expect(await json(previewRoute(post('/x', body), at('shop')))).toMatchObject({ status: 400, code: 'NO_FINDING' });
        }
        await nothingWritten();
    });
    it('a change that was not reviewed', async () => {
        expect(await create(scanId, all.B.id, '')).toMatchObject({ status: 409, code: 'REVIEW_FIRST' });
        await preview(scanId, all.B.id);
        expect(await create(scanId, all.B.id, 'other')).toMatchObject({ status: 409, code: 'REVIEW_FIRST' });
        await nothingWritten();
    });
    it('not signed in, no plan, and a used or missing permission', async () => {
        const { preview: shown } = await preview(scanId, all.B.id);
        await signIn(null);
        expect((await create(scanId, all.B.id, shown.id)).status).toBe(401);
        await signIn(ALICE);
        await db.query('DELETE FROM subscriptions WHERE user_id = $1', [ALICE]);
        expect(await create(scanId, all.B.id, shown.id)).toMatchObject({ status: 403, code: 'PLAN_REQUIRED' });
        expect(await preview(scanId, all.A.id)).toMatchObject({ status: 403, code: 'PLAN_REQUIRED' });
        await addPlan(ALICE);
        shop.canPush = false;
        expect(await preview(scanId, all.A.id)).toMatchObject({ status: 403, code: 'NO_WRITE_ACCESS' });
        shop.canPush = true;
        shop.failure = 'token';
        expect(await preview(scanId, all.A.id)).toMatchObject({ status: 401, code: 'GITHUB_SIGN_IN' });
        expect(await create(scanId, all.B.id, shown.id)).toMatchObject({ status: 401, code: 'GITHUB_SIGN_IN' });
        expect(shop.prompts).toHaveLength(1);
        await nothingWritten();
    });
    it("another person's finding, another repository, and another type", async () => {
        await signIn(BOB);
        expect((await preview(scanId, all.B.id)).code).toBe('STALE_SCAN');
        const bobScan = await runScan(BOB);
        expect((await preview(bobScan, all.B.id)).code).toBe('FINDING_NOT_FOUND');
        await signIn(ALICE);
        network.setRepo('fixture/other', FIXTURE);
        const otherScan = await runScan(ALICE, 'other');
        expect((await preview(scanId, all.B.id, {}, 'other')).code).toBe('STALE_SCAN');
        expect((await preview(otherScan, all.B.id, {}, 'other')).code).toBe('FINDING_NOT_FOUND');
        expect((await preview(scanId, all.B.id, { type: 'security' })).code).toBe('FINDING_NOT_FOUND');
        await nothingWritten();
    });
    it('an older scan, and a file that changed', async () => {
        const { preview: shown } = await preview(scanId, all.B.id);
        shop.branches.main['src/orders.ts'] = `// new first line\n${FIXTURE['src/orders.ts']}`;
        expect((await create(scanId, all.B.id, shown.id)).code).toBe('FILE_CHANGED');
        expect((await preview(scanId, all.A.id)).code).toBe('FILE_CHANGED');
        shop.branches.main['src/orders.ts'] = FIXTURE['src/orders.ts'];
        await runScan();
        expect((await create(scanId, all.B.id, shown.id)).code).toBe('STALE_SCAN');
        await nothingWritten();
    });
    it('a scan from before this change', async () => {
        await db.query("UPDATE scan_snapshots SET metrics = replace(metrics::text, 'findingId', 'old')::jsonb");
        expect((await bugs())[0].manualFix).toContain('new scan');
        expect((await preview(scanId, all.B.id)).code).toBe('OLD_SCAN');
    });
    it.each([['overbroad', 'UNSAFE_FIX'], ['noop', 'UNSAFE_FIX'], ['unrelated', 'UNSAFE_FIX'], ['broken-code', 'UNSAFE_FIX'],
        ['malformed', 'AI_UNREADABLE'], ['cut-off', 'AI_UNAVAILABLE'], ['down', 'AI_UNAVAILABLE']] as const)('AI answer: %s', async (mode, code) => {
        shop.ai = mode;
        expect((await preview(scanId, all.B.id)).code).toBe(code);
        expect(await operations()).toEqual([]);
        await nothingWritten();
        shop.ai = 'good';
        expect((await preview(scanId, all.B.id)).status).toBe('preview');
    });
    it('an AI that only adds a comment to hide the finding', async () => {
        shop.ai = 'comment';
        expect(await preview(scanId, all.A.id)).toMatchObject({ code: 'UNSAFE_FIX', error: expect.stringContaining('only adds a comment') });
        await nothingWritten();
    });
    it('a Free user cannot open a README pull request through the generator', async () => {
        await db.query('DELETE FROM subscriptions WHERE user_id = $1', [ALICE]);
        const generate = () => json(generateReadme(post('/x', { repoOwner: 'fixture', repoName: 'shop', autoCreatePr: true })));
        expect((await generate()).status).toBe(403);
        await nothingWritten();
        await addPlan(ALICE);
        expect(await generate()).toMatchObject({ status: 'completed', prUrl: 'https://github.com/fixture/shop/pull/1' });
        expect([shop.pulls.length, await uses()]).toEqual([1, 1]);
    });
    it('an AI that never answers', async () => {
        const normal = AI_CLIENT.timeout;
        AI_CLIENT.timeout = 200;
        shop.ai = 'hang';
        expect((await preview(scanId, all.B.id)).code).toBe('AI_UNAVAILABLE');
        AI_CLIENT.timeout = normal;
        expect(await operations()).toEqual([]);
        await nothingWritten();
    });
    it('the database fails before the claim', async () => {
        const { preview: shown } = await preview(scanId, all.B.id);
        database.failWhen = (method, path) => method === 'PATCH' && path === 'pull_request_suggestions';
        expect((await create(scanId, all.B.id, shown.id)).status).toBe(502);
        database.failWhen = null;
        await nothingWritten();
    });
});

it('a secret is never sent to the AI or stored', async () => {
    const secret = 'sk_live_51FictionalSecretValue99';
    useRepo(network.setRepo('fixture/shop', { 'src/key.ts': `export const apiToken = '${secret}';\n` }));
    const id = await runScan();
    const { issues: [issue] } = await json(securityRoute(get(), at('shop')));
    shop.ai = 'masked';
    expect((await preview(id, issue.id, { type: 'security' })).code).toBe('UNSAFE_FIX');
    shop.ai = 'good';
    const seen = await preview(id, issue.id, { type: 'security' });
    expect(seen.status).toBe('preview');
    expect(shop.prompts.join('\n')).not.toContain(secret);
    await create(id, issue.id, seen.preview.id, { type: 'security' });
    expect(shop.writes[1].content).toBe('export const apiToken = process.env.API_TOKEN;\n');
    expect(shop.pulls[0].body).toContain('old secret is still in the Git history');
    expect(JSON.stringify(shop.pulls[0])).not.toContain(secret);
});

it('README: the same text makes one pull request', async () => {
    const readme = () => json(createRoute(post('/x', { type: 'readme', content: '# Hi\n' }), at('shop')));
    const made = [await readme(), await readme()];
    expect(made).toMatchObject([{ status: 200, alreadyExisted: false }, { status: 200, alreadyExisted: true }]);
    expect(made[0].pr_url).toBe(made[1].pr_url);
    expect([shop.pulls.length, await uses()]).toEqual([1, 1]);
});

it('the scan saves what it did not read', async () => {
    useRepo(network.setRepo('fixture/shop', { ...FIXTURE, 'logo.png': 'x', 'node_modules/a.js': 'x', 'src/empty.ts': '' }, { truncated: true }));
    await runScan();
    const { coverage } = await json(bugsRoute(get(), at('shop')));
    expect(coverage).toMatchObject({ total: 5, scanned: 2, listCut: true });
    expect(coverage.total).toBe(coverage.scanned + coverage.unsupportedType + coverage.excludedFolder + coverage.tooLarge + coverage.overLimit + coverage.unreadable + coverage.empty);
});
