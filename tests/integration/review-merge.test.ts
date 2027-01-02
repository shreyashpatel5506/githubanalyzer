import { describe, expect, it } from 'vitest';
import { octokitFor } from '@/app/lib/github-server';
import { refreshPullRequests } from '@/app/lib/review/pull-requests';
import { createAdminClient } from '@/app/lib/supabase';
import { all, bugs, create, network, operations, preview, runScan, scanId, setupFixtureRepo, shop, uses } from '../support/fix-pr';
import { FIXTURE } from '../support/github';
import { ALICE, rows } from '../support/harness';

setupFixtureRepo();
const NAME = 'fixture/shop';
const repoId = async () => (await rows<{ id: string }>('SELECT id FROM repositories'))[0].id;
/** Opens a pull request for finding B (the await in the loop). */
async function publishB() {
    const { preview: change } = await preview(scanId, all.B.id);
    expect((await create(scanId, all.B.id, change.id)).status).toBe(200);
}
const pr = async () => (await operations())[0] as unknown as { pr_state: string; verification: string | null; verified_scan_id: string | null };

describe('a merged pull request', () => {
    it('is verified only by a later scan that contains the merge', async () => {
        await publishB();
        await runScan();
        expect(await pr()).toMatchObject({ pr_state: 'open', verification: null });
        network.finish(NAME, 1, 'merged');
        await refreshPullRequests(createAdminClient(), octokitFor('t', ALICE), { userId: ALICE, repoId: await repoId(), owner: 'fixture', repo: 'shop' });
        expect(await pr()).toMatchObject({ pr_state: 'merged', verification: null });
        const id = await runScan();
        expect(await pr()).toMatchObject({ pr_state: 'merged', verification: 'verified', verified_scan_id: id });
        expect(await uses()).toBe(1);
    });

    it('that did not help is reported, and the problem can get another pull request', async () => {
        await publishB();
        network.finish(NAME, 1, 'merged');
        network.push(NAME, { 'src/orders.ts': FIXTURE['src/orders.ts'] });
        const id = await runScan();
        expect(await pr()).toMatchObject({ pr_state: 'merged', verification: 'still_detected' });
        const again = (await bugs()).find(({ line }) => line === 4)!;
        const { preview: change } = await preview(id, again.id);
        expect((await create(id, again.id, change.id)).status).toBe(200);
        expect([shop.pulls.length, await uses()]).toEqual([2, 2]);
    });

    it('closed without a merge is not a fix', async () => {
        await publishB();
        network.finish(NAME, 1, 'closed');
        await runScan();
        expect(await pr()).toMatchObject({ pr_state: 'closed', verification: null });
        expect((await bugs()).filter(({ prUrl }) => prUrl)).toEqual([]);
    });
});
