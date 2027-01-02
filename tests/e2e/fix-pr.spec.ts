import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import type { Locator, Page } from '@playwright/test';
import { connectGitHub, expect, fakeRepo, sql, test, type User } from '../support/browser';
import { B_FIXED, FIXTURE } from '../support/github';

const shots = process.env.SCREENSHOT_DIR;
if (shots) mkdirSync(shots, { recursive: true });
const shoot = async (page: Page, name: string) => { if (shots) await page.screenshot({ path: `${shots}/${name}.png`, fullPage: true }); };

/** Runs the real scan of a fictional repository. Findings: A and C are empty catches, B is an await in a loop. */
async function scannedRepo(page: Page, user: User, options: object = {}) {
    const name = `fixture/shop-${randomUUID().slice(0, 8)}`;
    await fakeRepo(name, options, FIXTURE);
    await connectGitHub(user.id);
    await scan(page, name);
    return name;
}
async function scan(page: Page, name: string) {
    const { scanId } = await (await page.request.post('/api/scan/enqueue', { data: { repoFullName: name } })).json();
    await expect.poll(async () => (await (await page.request.get(`/api/scan/history?scanId=${scanId}`)).json()).scans[0].status, { timeout: 30_000 }).toBe('completed');
}
/** Records what the browser asks the server to do. */
function watchRequests(page: Page) {
    const requests: Array<{ step: string; body: { issueId: string } }> = [];
    page.on('request', (request) => { const step = request.url().match(/\/pr\/(\w+)$/)?.[1]; if (step) requests.push({ step, body: request.postDataJSON() }); });
    return requests;
}
const uses = async (user: User) => (await sql('SELECT pr_creations FROM usage_meters WHERE user_id = $1', [user.id]))[0]?.pr_creations ?? 0;
const row = (page: Page, file: string, line: number): Locator => page.getByRole('article').filter({ hasText: file }).filter({ hasText: new RegExp(`Line ${line}(?!\\d)`) });
const A = (page: Page) => row(page, 'src/orders.ts', 12), B = (page: Page) => row(page, 'src/orders.ts', 4), C = (page: Page) => row(page, 'src/mail.ts', 4);
const button = (scope: Locator, name: string) => scope.getByRole('button', { name, exact: true });
const fix = (scope: Locator) => button(scope, 'Generate Fix PR');
const viewPr = (scope: Locator) => scope.getByRole('link', { name: 'View PR' });

for (const [device, viewport] of [['desktop', { width: 1280, height: 900 }], ['phone', { width: 390, height: 844 }]] as const) {
    test(`only B works, shows its change and gets a pull request (${device})`, async ({ page, newUser }) => {
        await page.setViewportSize(viewport);
        const user = await newUser('pro');
        const name = await scannedRepo(page, user, { aiDelayMs: 2500 });
        const requests = watchRequests(page);
        await page.goto(`/repos/${name}/bugs`);
        await expect(page.getByText('Scanned 2 of 2 files.')).toBeVisible();
        await expect(page.getByRole('button', { name: 'Fix PR', exact: true })).toHaveCount(0);

        // A filter must not change which finding is used, and hiding the row must not lose its progress.
        await page.getByRole('button', { name: /Low/ }).click();
        await expect(page.getByRole('article')).toHaveCount(1);
        await fix(B(page)).dblclick();
        await page.getByRole('button', { name: /All$/ }).click();
        await expect(button(B(page), 'Preparing fix...')).toBeDisabled();
        await expect(fix(A(page))).toBeEnabled();
        await expect(fix(C(page))).toBeEnabled();
        await shoot(page, `1-only-b-pending-${device}`);

        const change = B(page).getByRole('region', { name: 'Suggested change' });
        await expect(change.locator('[data-kind=removed]')).toHaveCount(5);
        await expect(change.locator('[data-kind=added]')).toHaveText(/Promise\.all/);
        await expect(change).toContainText('src/orders.ts');
        expect((await fakeRepo(name)).writes).toEqual([]);
        await shoot(page, `2-check-the-change-${device}`);
        expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);

        await button(B(page), 'Create pull request').dblclick();
        await expect(viewPr(B(page))).toHaveAttribute('href', `https://github.com/${name}/pull/1`);
        await expect(viewPr(page.getByRole('main'))).toHaveCount(1);
        await expect(fix(A(page))).toBeEnabled();
        await expect(fix(C(page))).toBeEnabled();
        await shoot(page, `3-view-pr-only-on-b-${device}`);

        expect(requests.map(({ step }) => step)).toEqual(['preview', 'create']);
        expect(requests[0].body).not.toHaveProperty('issue');
        const { writes, pulls } = await fakeRepo(name);
        expect(writes.map(({ kind }: { kind: string }) => kind)).toEqual(['branch', 'file', 'pull']);
        expect(writes[1]).toMatchObject({ path: 'src/orders.ts', content: B_FIXED });
        expect([pulls.length, await uses(user)]).toEqual([1, 1]);

        await page.reload();
        await expect(viewPr(B(page))).toBeVisible();
        await expect(viewPr(page.getByRole('main'))).toHaveCount(1);
        // A new scan finds the same problem. It keeps its open pull request, and A and C still have none.
        await scan(page, name);
        await page.reload();
        await expect(viewPr(B(page))).toHaveAttribute('href', `https://github.com/${name}/pull/1`);
        await expect(viewPr(page.getByRole('main'))).toHaveCount(1);
        await expect(fix(A(page))).toBeEnabled();
        await expect(fix(C(page))).toBeEnabled();
    });
}

test('findings finish in any order, each in its own row', async ({ page, newUser }) => {
    const name = await scannedRepo(page, await newUser('pro'));
    await page.goto(`/repos/${name}/bugs`);
    // B is answered only after C.
    let release = () => {};
    const gate = new Promise<void>((done) => { release = done; });
    let first = true;
    await page.route('**/pr/preview', async (route) => { if (first) { first = false; await gate; } await route.continue(); });
    await fix(B(page)).click();
    await fix(C(page)).click();
    await expect(C(page).getByRole('region', { name: 'Suggested change' })).toContainText('src/mail.ts');
    await expect(button(B(page), 'Preparing fix...')).toBeVisible();
    release();
    await expect(B(page).getByRole('region', { name: 'Suggested change' })).toContainText('src/orders.ts');
    await button(C(page), 'Create pull request').click();
    await expect(viewPr(C(page))).toHaveAttribute('href', /pull\/1$/);
    await button(B(page), 'Create pull request').click();
    await expect(viewPr(B(page))).toHaveAttribute('href', /pull\/2$/);
    await expect(fix(A(page))).toBeEnabled();
});

test('a lost answer and a failed GitHub call can be tried again without a second pull request', async ({ page, newUser }) => {
    const user = await newUser('pro');
    const name = await scannedRepo(page, user);
    await page.goto(`/repos/${name}/bugs`);
    await fix(B(page)).click();
    await fakeRepo(name, { failure: 'file-500' });
    await button(B(page), 'Create pull request').click();
    await expect(B(page).getByRole('alert')).toContainText('try again safely');
    await expect(page.getByRole('main').getByRole('alert')).toHaveCount(1);
    await expect(fix(A(page))).toBeEnabled();
    await shoot(page, '4-error-only-on-b');
    await fakeRepo(name, { failure: '' });
    // The server finishes, but the browser never hears it.
    await page.route('**/pr/create', async (route) => { await route.fetch(); await route.abort(); }, { times: 1 });
    await button(B(page), 'Try again').click();
    await expect(B(page).getByRole('alert')).toContainText('did not get an answer');
    await button(B(page), 'Try again').click();
    await expect(viewPr(B(page))).toHaveAttribute('href', /pull\/1$/);
    await expect(B(page).getByText('This finding already has a pull request.')).toBeVisible();
    expect([(await fakeRepo(name)).pulls.length, await uses(user)]).toEqual([1, 1]);
});

test('an unsafe change is refused in its own row, and the keyboard is enough', async ({ page, newUser }) => {
    const name = await scannedRepo(page, await newUser('pro'), { ai: 'overbroad' });
    await page.goto(`/repos/${name}/bugs`);
    await fix(B(page)).focus();
    await page.keyboard.press('Enter');
    await expect(B(page).getByRole('alert')).toContainText('nothing was changed');
    await shoot(page, '5-unsafe-change-refused');
    expect((await fakeRepo(name)).writes).toEqual([]);
    await fakeRepo(name, { ai: 'good' });
    await button(B(page), 'Try again').focus();
    await page.keyboard.press('Enter');
    await button(B(page), 'Create pull request').focus();
    await page.keyboard.press('Enter');
    await expect(viewPr(B(page))).toBeVisible();
});

test('a newer scan in another tab stops an old fix', async ({ page, newUser }) => {
    const name = await scannedRepo(page, await newUser('pro'));
    await page.goto(`/repos/${name}/bugs`);
    await fix(B(page)).click();
    await expect(button(B(page), 'Create pull request')).toBeVisible();
    await scan(page, name);
    await button(B(page), 'Create pull request').click();
    await expect(B(page).getByRole('alert')).toContainText('not from your latest scan');
    await expect(button(B(page), 'Try again')).toHaveCount(0);
    expect((await fakeRepo(name)).writes).toEqual([]);
});

test('a Free user is asked to upgrade, and nothing is created', async ({ page, newUser }) => {
    const user = await newUser();
    const name = `fixture/smell-${randomUUID().slice(0, 8)}`;
    await fakeRepo(name, {}, { 'src/a.ts': "import { join } from 'path';\nexport const a = 1;\n" });
    await connectGitHub(user.id);
    await scan(page, name);
    await page.goto(`/repos/${name}/code-smells`);
    await fix(page.getByRole('article').first()).click();
    await expect(page.getByRole('heading', { name: 'Upgrade Required' })).toBeVisible();
    await shoot(page, '6-free-upgrade');
    expect((await fakeRepo(name)).writes).toEqual([]);
});
