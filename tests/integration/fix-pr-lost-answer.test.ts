import { describe, expect, it } from 'vitest';
import { all, create, operations, preview, scanId, setupFixtureRepo, shop, uses } from '../support/fix-pr';
import { database, db } from '../support/harness';

setupFixtureRepo();

describe('a lost answer', () => {
    it('GitHub made the pull request, but its answer was lost', async () => {
        const { preview: shown } = await preview(scanId, all.B.id);
        shop.failure = 'lost-pull';
        expect(await create(scanId, all.B.id, shown.id)).toMatchObject({ status: 502, code: 'FAILED' });
        expect([shop.pulls.length, await uses()]).toEqual([1, 0]);
        shop.failure = '';
        expect(await create(scanId, all.B.id, shown.id)).toMatchObject({ status: 200, pr_url: shop.pulls[0].html_url });
        expect([shop.writes.length, shop.pulls.length, await uses()]).toEqual([3, 1, 1]);
    });
    it.each(['file-500', 'pull-500'] as const)('%s: a second try continues on the same branch', async (failure) => {
        const { preview: shown } = await preview(scanId, all.B.id);
        shop.failure = failure;
        expect((await create(scanId, all.B.id, shown.id)).status).toBe(502);
        expect(await uses()).toBe(0);
        shop.failure = '';
        expect((await create(scanId, all.B.id, shown.id)).status).toBe(200);
        expect(shop.writes.map(({ kind }) => kind)).toEqual(['branch', 'file', 'pull']);
        expect([shop.pulls.length, await uses()]).toEqual([1, 1]);
    });
    it('the server stopped after GitHub, before the result was saved', async () => {
        const { preview: shown } = await preview(scanId, all.B.id);
        await create(scanId, all.B.id, shown.id);
        await db.query("UPDATE pull_request_suggestions SET status = 'publishing', github_pr_url = NULL");
        expect(await create(scanId, all.B.id, shown.id)).toMatchObject({ status: 409, code: 'IN_PROGRESS' });
        await db.query("UPDATE pull_request_suggestions SET created_at = now() - interval '5 minutes'");
        expect(await create(scanId, all.B.id, shown.id)).toMatchObject({ status: 200, pr_url: shop.pulls[0].html_url });
        expect([shop.writes.length, await uses()]).toEqual([3, 1]);
    });
    it('the pull request exists, but the database could not save it', async () => {
        const { preview: shown } = await preview(scanId, all.B.id);
        let saves = 0;
        database.failWhen = (method, path) => method === 'PATCH' && path === 'pull_request_suggestions' && ++saves > 1;
        expect(await create(scanId, all.B.id, shown.id)).toMatchObject({ status: 200, pr_url: shop.pulls[0].html_url });
        database.failWhen = null;
        await db.query("UPDATE pull_request_suggestions SET created_at = now() - interval '5 minutes'");
        expect(await create(scanId, all.B.id, shown.id)).toMatchObject({ status: 200, pr_url: shop.pulls[0].html_url });
        expect([shop.writes.length, await uses()]).toEqual([3, 1]);
    });
    it('a stopped preparation can be started again', async () => {
        await preview(scanId, all.B.id);
        await db.query("UPDATE pull_request_suggestions SET status = 'preparing', created_at = now() - interval '5 minutes'");
        expect((await preview(scanId, all.B.id)).status).toBe('preview');
        expect(await operations()).toHaveLength(1);
    });
});
