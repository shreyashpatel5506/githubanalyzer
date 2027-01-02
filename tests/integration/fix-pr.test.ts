import { describe, expect, it } from 'vitest';
import { all, at, bugs, create, findings, operations, preview, scanId, setupFixtureRepo, shop, uses } from '../support/fix-pr';
import { B_FIXED, FIXTURE } from '../support/github';

setupFixtureRepo();

describe('one finding, one pull request', () => {
    it('B changes only its own lines, on one branch, and counts one use', async () => {
        const seen = await preview(scanId, all.B.id);
        expect(seen).toMatchObject({ status: 'preview', preview: { file: 'src/orders.ts', baseBranch: 'main' } });
        expect([shop.writes, await uses()]).toEqual([[], 0]);

        const made = await create(scanId, all.B.id, seen.preview.id);
        expect(made).toMatchObject({ status: 200, alreadyExisted: false, pr_url: 'https://github.com/fixture/shop/pull/1' });
        expect(shop.writes.map(({ kind }) => kind)).toEqual(['branch', 'file', 'pull']);
        expect(new Set(shop.writes.map(({ branch }) => branch)).size).toBe(1);
        expect(shop.writes[1]).toMatchObject({ path: 'src/orders.ts', content: B_FIXED });
        expect(shop.writes[1].content).toContain('catch (error) {}\n  return   null;');
        expect(shop.branches.main).toEqual(FIXTURE);
        expect(shop.pulls[0]).toMatchObject({ base: 'main' });
        expect(shop.pulls[0].body).toContain('Line: 4');
        expect(await uses()).toBe(1);
        expect((await bugs()).filter(({ prUrl }) => prUrl).map(({ id, prUrl }) => [id, prUrl])).toEqual([[all.B.id, made.pr_url]]);
    });
    it('publishes exactly the lines that were shown', async () => {
        const { preview: shown } = await preview(scanId, all.A.id);
        expect(shown.lines.filter(({ kind }: { kind: string }) => kind !== 'same')).toEqual([
            { kind: 'removed', number: 12, text: '  } catch (error) {}' }, { kind: 'added', number: 12, text: '  } catch (error) { throw error; }' }]);
        await create(scanId, all.A.id, shown.id);
        expect(shop.writes[1].content).toBe(FIXTURE['src/orders.ts'].replace('catch (error) {}', 'catch (error) { throw error; }'));
    });
    it('ten requests at the same time still make one operation, AI call, branch and pull request', async () => {
        shop.aiDelayMs = 100;
        const previews = await Promise.all(Array.from({ length: 10 }, () => preview(scanId, all.B.id)));
        expect(previews.filter(({ status }) => status === 'preview')).toHaveLength(1);
        expect(previews.filter(({ code }) => code === 'IN_PROGRESS')).toHaveLength(9);
        expect(shop.prompts).toHaveLength(1);
        const { preview: shown } = await preview(scanId, all.B.id);
        expect(shop.prompts).toHaveLength(1);
        const made = await Promise.all(Array.from({ length: 10 }, () => create(scanId, all.B.id, shown.id)));
        expect(made.filter(({ status }) => status === 200).length).toBeGreaterThanOrEqual(1);
        expect(made.filter(({ status, code }) => status !== 200 && code !== 'IN_PROGRESS')).toEqual([]);
        expect([shop.writes.length, shop.pulls.length, (await operations()).length, await uses()]).toEqual([3, 1, 1, 1]);
        expect(await create(scanId, all.B.id, shown.id)).toMatchObject({ status: 200, alreadyExisted: true, pr_url: shop.pulls[0].html_url });
        expect(await uses()).toBe(1);
    });
    it('different findings can finish in any order', async () => {
        const [c, b] = await Promise.all([preview(scanId, all.C.id), preview(scanId, all.B.id)]);
        const made = await Promise.all([create(scanId, all.C.id, c.preview.id), create(scanId, all.B.id, b.preview.id)]);
        expect(new Set(made.map(({ pr_url }) => pr_url)).size).toBe(2);
        const fileOf = (url: string) => shop.writes.find(({ kind, branch }) => kind === 'file' && branch === shop.pulls.find((pull) => pull.html_url === url)!.head)!.path;
        expect(made.map(({ pr_url }) => fileOf(pr_url))).toEqual(['src/mail.ts', 'src/orders.ts']);
        expect(await uses()).toBe(2);
    });
    it('the browser cannot choose another file', async () => {
        const issue = { issue: { ...all.C }, fileName: 'src/mail.ts', file: 'src/mail.ts', line: 1 };
        const seen = await preview(scanId, all.B.id, issue);
        await create(scanId, all.B.id, seen.preview.id, issue);
        expect(shop.writes[1].path).toBe('src/orders.ts');
    });
});
