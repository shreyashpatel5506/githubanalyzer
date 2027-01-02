import { randomUUID } from 'node:crypto';
import type { Page } from '@playwright/test';
import { chargesOf, connectGitHub, expect, fakeRepo, finishPull, pay, pushTo, sql, test } from '../support/browser';

const three = (b = 'rows[rows.length]') => `export function first(names: string[]) {
  return names[names.length];
}

export function second(rows: number[]) {
  return ${b};
}

export function third(ids: string[]) {
  return ids[ids.length];
}
`;
const newRepo = async (files: Record<string, string>, options: object = {}) => {
    const name = `fixture/story-${randomUUID().slice(0, 8)}`;
    await fakeRepo(name, options, files);
    return name;
};
const list = (page: Page) => page.getByRole('region', { name: 'Findings' });
const last = (page: Page) => page.getByRole('region', { name: 'Last review' });
const item = (page: Page, line: number) => list(page).getByRole('button', { name: new RegExp(`src/list\\.ts:${line}$`) });
const firstScan = async (page: Page) => {
    await page.getByRole('button', { name: 'Run first scan' }).click();
    await expect(last(page)).toContainText('Last good review', { timeout: 30_000 });
};
const rescan = async (page: Page, text: string | RegExp) => {
    await page.getByRole('button', { name: 'Review changes since last scan' }).click();
    await expect(last(page)).toContainText(text, { timeout: 30_000 });
};

test('from the sample to a paid fix, a verified merge, a renewal and the end of the plan', async ({ page, context, newUser }) => {
    test.setTimeout(180_000);
    const repo = await newRepo({ 'src/list.ts': three() });
    const root = `/repos/${repo}/review`;

    // The sample, without an account.
    await page.goto('/');
    await page.getByRole('link', { name: 'Try a sample review' }).click();
    for (const button of ['See the new commit', 'See what we found', 'See the fix', 'See the next review']) await page.getByRole('button', { name: button }).click();
    await expect(page.getByText('No longer detected')).toBeVisible();

    // Free: one scan. The bugs are counted, but their place does not leave the server.
    const user = await newUser();
    await connectGitHub(user.id);
    await page.goto(root);
    await firstScan(page);
    await expect(list(page)).toContainText('This scan also found 3 possible bugs.');
    const free = await page.evaluate((path) => fetch(path).then((res) => res.text()), `/api${root}`);
    expect(free).not.toContain('src/list.ts');
    expect(free).not.toContain('INDEX_PAST_END');
    await page.getByRole('link', { name: 'Get Pro' }).click();

    // The mocked payment, and back to the same problem.
    await expect(page.getByRole('dialog')).toContainText('$3');
    await pay(page);
    await page.getByRole('dialog').getByRole('link', { name: 'Go back to where you were' }).click();
    await expect(page.getByRole('article')).toContainText('src/list.ts:2');
    expect(await chargesOf(user.id)).toHaveLength(1);
    expect((await fakeRepo(repo)).writes).toEqual([]);

    // B of A, B and C. Two clicks on the last button open one pull request.
    await item(page, 6).click();
    await page.getByRole('button', { name: 'Generate Fix PR' }).click();
    const change = page.getByRole('region', { name: 'Suggested change' });
    await expect(change.locator('[data-kind=removed]')).toHaveText(/return rows\[rows\.length\];/);
    await expect(change).toContainText(repo);
    await change.getByRole('button', { name: 'Create pull request' }).dblclick();
    await expect(page.getByRole('article').getByRole('link', { name: 'View PR' })).toBeVisible();
    let github = await fakeRepo(repo);
    expect(github.pulls).toHaveLength(1);
    expect(github.branches[github.pulls[0].head]['src/list.ts']).toBe(three('rows[rows.length - 1]'));
    expect(await sql('SELECT pr_creations FROM usage_meters WHERE user_id = $1', [user.id])).toEqual([{ pr_creations: 1 }]);

    // After a reload and a scan with moved lines it is still the same problem with the same pull request.
    await page.reload();
    await expect(item(page, 6)).toContainText('PR open');
    await pushTo(repo, { 'src/list.ts': `// A note.\n// Another note.\n${three()}` });
    await page.reload();
    await expect(page.getByText('There is newer code on GitHub')).toBeVisible();
    await rescan(page, '1 file changed');
    await expect(item(page, 8)).toContainText('PR open');
    await expect(item(page, 4)).toContainText('Still open');
    await expect(last(page)).toContainText('No new problem found.');

    // Merged, and verified only after a scan of the merged code.
    await finishPull(repo, 1, 'merged');
    await page.reload();
    await expect(item(page, 8)).toContainText('PR merged, not checked yet');
    await rescan(page, '1 file changed');
    await list(page).getByRole('button', { name: /^Gone or not checked/ }).click();
    await expect(item(page, 8)).toContainText('Fix verified');

    // A later commit brings another problem.
    await pushTo(repo, { 'src/more.ts': 'export function newest(posts: string[]) {\n  return posts[posts.length];\n}\n' });
    await rescan(page, '1 new problem found.');
    await list(page).getByRole('button', { name: /^New \(1\)/ }).click();
    await expect(list(page)).toContainText('src/more.ts:2');

    // The client summary has no file names until they are asked for.
    await page.getByRole('link', { name: 'Client summary' }).click();
    const text = page.getByRole('textbox', { name: 'Summary text' });
    await expect(text).toHaveValue(/Still open[\s\S]*Not checked/);
    expect(await text.inputValue()).not.toContain('src/');
    await page.getByRole('checkbox', { name: 'Add file names' }).check();
    await expect(text).toHaveValue(/src\/more\.ts/);

    await page.goto('/reviews');
    await expect(page.getByText('Fixes verified').locator('xpath=ancestor::summary')).toContainText('1');
    await expect(page.getByText('Revisions reviewed').locator('xpath=ancestor::summary')).toContainText('4');

    // Three days before the end: renew by hand. The days left are kept.
    await sql("UPDATE subscriptions SET ends_at = now() + interval '3 days' WHERE user_id = $1", [user.id]);
    await page.goto('/account');
    await page.getByRole('button', { name: 'Not now' }).click();
    await expect(page.getByText('Nothing is charged')).toBeVisible();
    await page.reload();
    await page.getByRole('link', { name: 'Renew for 30 days' }).click();
    await pay(page);
    await page.getByRole('dialog').getByRole('link', { name: 'Go back to where you were' }).click();
    await expect(page.getByText('It does not renew by itself.')).toBeVisible();
    const [{ days }] = await sql('SELECT round(extract(epoch FROM max(ends_at) - now()) / 86400) AS days FROM subscriptions WHERE user_id = $1', [user.id]);
    expect(Number(days)).toBe(33);
    expect(await chargesOf(user.id)).toHaveLength(2);

    // After the end: Free again, with the history kept and the bugs closed.
    await sql("UPDATE subscriptions SET ends_at = now() - interval '1 minute' WHERE user_id = $1", [user.id]);
    await page.goto('/account');
    await expect(page.getByText('You are on the Free plan now.')).toBeVisible();
    await expect(page.getByRole('link', { name: 'Get Pro again' })).toBeVisible();
    await page.goto(root);
    await expect(list(page)).toContainText('This scan also found 3 possible bugs.');
    github = await fakeRepo(repo);
    expect(github.pulls).toHaveLength(1);
    await context.clearCookies();
    await page.goto(root);
    await expect(page.getByText('Sign in to see the review of this repository.')).toBeVisible();
});

test('the agent: push, duplicate message, one review, one change, double approval, one pull request, merge, verified', async ({ page, newUser }) => {
    test.setTimeout(120_000);
    const repo = await newRepo({ 'src/app.ts': 'export const app = 1;\n' });
    const user = await newUser('pro');
    await connectGitHub(user.id);
    await page.goto(`/repos/${repo}/review`);
    await firstScan(page);
    await page.getByRole('link', { name: 'Agent' }).click();
    await expect(page.getByText('Off. Nothing is watched.')).toBeVisible();
    await page.getByRole('radio', { name: /Review \+ prepare one fix/ }).check();
    await page.getByRole('button', { name: 'Turn on' }).click();
    await expect(page.getByLabel('Agent status')).toContainText('Setup required');

    const { createHmac } = await import('node:crypto');
    const setup = await page.evaluate((path) => fetch(path).then((res) => res.json()), `/api/repos/${repo}/review/agent`);
    const [{ github_repo_id: id }] = await sql('SELECT github_repo_id FROM repositories WHERE full_name = $1', [repo]);
    const deliver = async (sha: string) => {
        const body = JSON.stringify({ ref: 'refs/heads/main', after: sha, repository: { id: Number(id) } });
        const res = await fetch(setup.setup.url, { method: 'POST', body, headers: { 'x-github-event': 'push', 'x-hub-signature-256': `sha256=${createHmac('sha256', setup.setup.secret).update(body).digest('hex')}` } });
        return (await res.json()).queued;
    };
    const { after } = await pushTo(repo, { 'src/list.ts': three().split('\n\n')[0] + '\n' });
    expect((await Promise.all([deliver(after), deliver(after)])).sort()).toEqual([false, true]);

    const waiting = page.getByRole('region', { name: 'Waiting for you' }).getByRole('article');
    await expect(async () => { await page.reload(); await expect(waiting).toContainText('New problem, with a prepared fix', { timeout: 3000 }); }).toPass({ timeout: 40_000 });
    await expect(page.getByLabel('Agent status')).toContainText('Watching');
    await expect(waiting).toHaveCount(1);
    await expect(waiting.locator('[data-kind=added]')).toHaveText(/names\[names\.length - 1\]/);
    expect((await fakeRepo(repo)).writes).toEqual([]);

    await waiting.getByRole('button', { name: 'Approve & create PR' }).dblclick();
    await expect(page.getByText('Pull request created.')).toBeVisible();
    expect((await fakeRepo(repo)).pulls).toHaveLength(1);

    const merged = await finishPull(repo, 1, 'merged');
    expect(await deliver(merged.after)).toBe(true);
    await expect(async () => {
        expect(await sql('SELECT verification FROM pull_request_suggestions WHERE user_id = $1', [user.id])).toEqual([{ verification: 'verified' }]);
    }).toPass({ timeout: 30_000 });
    await page.getByRole('button', { name: 'Pause' }).click();
    await expect(page.getByLabel('Agent status')).toContainText('Paused');
    expect(await deliver((await pushTo(repo, { 'src/list.ts': three() })).after)).toBe(false);
});

test('a clean repository, an unchanged second visit, and a false alarm that stays away', async ({ page, newUser }) => {
    test.setTimeout(90_000);
    const user = await newUser('pro');
    await connectGitHub(user.id);
    const clean = await newRepo({ 'src/app.ts': 'export const app = 1;\n' });
    await page.goto(`/repos/${clean}/review`);
    await firstScan(page);
    await expect(list(page)).toContainText('Nothing needs your attention');
    await page.getByRole('button', { name: 'Review changes since last scan' }).click();
    await expect(page.getByText('No code changed since the last review, so nothing was used.')).toBeVisible();
    expect(await sql('SELECT repo_scans FROM usage_meters WHERE user_id = $1', [user.id])).toEqual([{ repo_scans: 1 }]);

    const repo = await newRepo({ 'src/list.ts': three() });
    await page.goto(`/repos/${repo}/review`);
    await firstScan(page);
    await item(page, 2).click();
    await page.getByRole('button', { name: 'Not an issue' }).click();
    await expect(page.getByText('You said this is not an issue.')).toBeVisible();
    await expect(item(page, 2)).toHaveCount(0);
    await page.getByRole('button', { name: 'Undo' }).click();
    await expect(item(page, 2)).toBeVisible();
});

test('a list of files that was cut off, a failed scan and lost access say so and offer a way on', async ({ page, newUser }) => {
    test.setTimeout(90_000);
    const user = await newUser('pro');
    await connectGitHub(user.id);
    const repo = await newRepo({ 'src/list.ts': three() }, { truncated: true });
    await page.goto(`/repos/${repo}/review`);
    await firstScan(page);
    await expect(page.getByText('Part of this repository was not checked')).toBeVisible();
    await pushTo(repo, { 'src/new.ts': 'export const one = 1;\n' });
    await fakeRepo(repo, { failure: 'token' });
    await page.getByRole('button', { name: 'Review changes since last scan' }).click();
    await expect(page.getByText('GitHub no longer gives us access to this repository')).toBeVisible({ timeout: 30_000 });
    // It was refused before it started, so nothing was used. Next, a scan that began and then failed.
    expect(await sql('SELECT repo_scans FROM usage_meters WHERE user_id = $1', [user.id])).toEqual([{ repo_scans: 1 }]);
    await sql("INSERT INTO repo_scans (repo_id, requested_by_user_id, status, branch, error_message) SELECT repo_id, requested_by_user_id, 'failed', 'main', 'The scan was interrupted.' FROM repo_scans WHERE requested_by_user_id = $1 LIMIT 1", [user.id]);
    await page.reload();
    await expect(page.getByText('The last scan failed')).toBeVisible();
    await expect(page.getByText('You still see the last good review.')).toBeVisible();
    await expect(item(page, 2)).toBeVisible();
});

test('on a phone and by keyboard: the list, one finding, and back to the same place', async ({ page, newUser }) => {
    test.setTimeout(90_000);
    await page.setViewportSize({ width: 390, height: 844 });
    const user = await newUser('pro');
    await connectGitHub(user.id);
    const files = Object.fromEntries(Array.from({ length: 14 }, (_, index) => [`src/part-${String(index).padStart(2, '0')}.ts`, `export function pick${index}(items: string[]) {\n  return items[items.length];\n}\n`]));
    const repo = await newRepo(files);
    await page.goto(`/repos/${repo}/review?show=all`);
    await firstScan(page);
    const target = list(page).getByRole('button', { name: /part-12\.ts/ });
    await target.scrollIntoViewIfNeeded();
    const before = await page.evaluate(() => window.scrollY);
    await target.focus();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('heading', { name: 'Reads past the last item' })).toBeFocused();
    await expect(list(page)).toBeHidden();
    await page.getByRole('button', { name: 'Back to the list' }).click();
    await expect(target).toBeVisible();
    await expect(page).toHaveURL(/show=all$/);
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(before - 120);
    for (const path of ['/demo', '/repos', '/reviews', '/account', `/repos/${repo}/review`, `/repos/${repo}/review/summary`, `/repos/${repo}/review/agent`]) {
        await page.goto(path);
        await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
        expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth), `${path} is not wider than the phone`).toBeLessThanOrEqual(0);
    }
});
