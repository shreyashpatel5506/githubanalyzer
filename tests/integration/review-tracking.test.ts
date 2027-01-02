import { describe, expect, it } from 'vitest';
import { loadBaseline } from '@/app/lib/review/store';
import { createAdminClient } from '@/app/lib/supabase';
import { all, bugs, create, network, preview, runScan, scanId, setupFixtureRepo, shop, uses } from '../support/fix-pr';
import { FIXTURE } from '../support/github';
import { ALICE, BOB, db, rows, signIn } from '../support/harness';

setupFixtureRepo();
const NAME = 'fixture/shop';
type Track = { id: string; status: string; is_new: boolean; file_path: string; line: number; feedback: string | null };
const tracks = (user = ALICE) => rows<Track>('SELECT * FROM tracked_findings WHERE user_id = $1 ORDER BY file_path, line', [user]);
const repoId = async () => (await rows<{ id: string }>('SELECT id FROM repositories'))[0].id;
const baseline = async () => (await loadBaseline(createAdminClient(), ALICE, await repoId(), 'main'))!;
const LAST = "export function last(items: string[]) {\n  return items[items.length];\n}\n";
/** Opens a pull request for finding B (the await in the loop). */
async function publishB() {
    const { preview: change } = await preview(scanId, all.B.id);
    expect((await create(scanId, all.B.id, change.id)).status).toBe(200);
}

describe('the next scan', () => {
    it('keeps the identity and the pull request of a finding whose lines moved', async () => {
        await publishB();
        const before = await tracks();
        network.push(NAME, { 'src/orders.ts': `// one\n// two\n${FIXTURE['src/orders.ts']}` });
        await runScan();
        expect((await tracks()).map(({ id }) => id).sort()).toEqual(before.map(({ id }) => id).sort());
        const now = await bugs();
        expect(now.filter(({ prUrl }) => prUrl).map(({ fileName, line }) => [fileName, line])).toEqual([['src/orders.ts', 6]]);

        // The same problem never gets a second pull request, also not from the new scan.
        const moved = now.find(({ line }) => line === 6)!;
        const newScan = (await baseline()).scanId;
        expect(await preview(newScan, moved.id)).toMatchObject({ status: 'published' });
        expect([shop.pulls.length, await uses()]).toEqual([1, 1]);
    });

    it('tells new, still open and fixed problems apart, and reads only what changed', async () => {
        network.push(NAME, { 'src/mail.ts': FIXTURE['src/mail.ts'].replace('catch (error) {}', 'catch { return undefined; }'), 'src/last.ts': LAST });
        shop.reads = 0;
        const prompts = shop.prompts.length;
        const id = await runScan(ALICE, 'shop', 'changes');
        const review = await baseline();
        expect(review.scanId).toBe(id);
        expect(review.findings.map(({ fileName, state }) => [fileName, state]).sort()).toEqual([['src/last.ts', 'new'], ['src/orders.ts', 'open'], ['src/orders.ts', 'open']]);
        expect((await tracks()).map(({ file_path, status }) => [file_path, status])).toEqual([
            ['src/last.ts', 'open'], ['src/mail.ts', 'not_detected'], ['src/orders.ts', 'open'], ['src/orders.ts', 'open'],
        ]);
        expect([shop.reads, shop.prompts.length - prompts]).toEqual([2, 0]);
    });

    it('a first scan calls nothing new', async () => {
        expect((await tracks()).every(({ is_new }) => !is_new)).toBe(true);
        expect((await baseline()).findings.every(({ state }) => state === 'baseline')).toBe(true);
    });

    it('that fails keeps the good baseline and every status', async () => {
        const [before, good] = [await tracks(), await baseline()];
        network.push(NAME, { 'src/last.ts': LAST });
        shop.failure = 'token';
        await expect(runScan()).rejects.toThrow();
        expect(await tracks()).toEqual(before);
        expect((await baseline()).scanId).toBe(good.scanId);
    });

    it('belongs to one person: another account has its own findings', async () => {
        await signIn(BOB);
        await runScan(BOB);
        const [alice, bob] = [await tracks(ALICE), await tracks(BOB)];
        expect(bob).toHaveLength(alice.length);
        expect(bob.some(({ id }) => alice.some((one) => one.id === id))).toBe(false);
    });

    it('an old page cannot publish after a newer scan', async () => {
        const { preview: change } = await preview(scanId, all.B.id);
        await runScan();
        expect(await create(scanId, all.B.id, change.id)).toMatchObject({ status: 409, code: 'STALE_SCAN' });
        expect(shop.writes).toEqual([]);
    });
});

describe('a dismissed finding', () => {
    const dismiss = (id: string) => db.query("UPDATE tracked_findings SET feedback = 'not_an_issue', dismissed_context = context WHERE id = $1", [id]);
    it('stays dismissed when lines move, and returns when the code around it changes', async () => {
        const mail = (await tracks()).find(({ file_path }) => file_path === 'src/mail.ts')!;
        await dismiss(mail.id);
        network.push(NAME, { 'src/mail.ts': `\n\n${FIXTURE['src/mail.ts']}` });
        await runScan();
        expect((await tracks()).find(({ id }) => id === mail.id)).toMatchObject({ feedback: 'not_an_issue', line: 6 });
        network.push(NAME, { 'src/mail.ts': FIXTURE['src/mail.ts'].replace('return JSON.parse(text);', 'return sendMail(JSON.parse(text));') });
        await runScan();
        expect((await tracks()).find(({ id }) => id === mail.id)).toMatchObject({ feedback: null });
    });
});
