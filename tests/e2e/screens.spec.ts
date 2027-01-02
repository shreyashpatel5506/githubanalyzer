import { connectGitHub, expect, fakeRepo, pushTo, sql, test } from '../support/browser';
import { FIXTURE } from '../support/github';

/** Not a check: saves pictures of the main screens when SCREENS names a folder. */
const folder = process.env.SCREENS;
test.skip(!folder, 'Only when SCREENS is set');

for (const [size, viewport] of Object.entries({ desktop: { width: 1280, height: 800 }, mobile: { width: 390, height: 844 } })) {
    test(`screens ${size}`, async ({ page, newUser }) => {
        test.setTimeout(180_000);
        await page.setViewportSize(viewport);
        const shot = async (name: string, fullPage = false) => {
            await page.evaluate(() => window.scrollTo(0, 0));
            await page.screenshot({ path: `${folder}/${size}-${name}.png`, fullPage });
        };
        await page.goto('/');
        await shot('home');
        const user = await newUser('pro');
        await connectGitHub(user.id);
        const repo = `fixture/screens-${size}`;
        await fakeRepo(repo, {}, FIXTURE);
        for (const [name, path] of [['repos', '/repos'], ['repo', `/repos/${repo}`], ['pricing', '/pricing'], ['plans', '/plans'], ['dashboard', '/dashboard']]) {
            await page.goto(path);
            await page.waitForLoadState('networkidle').catch(() => undefined);
            await shot(name);
        }
        // The release review, from the sample to an approved change.
        await page.goto('/demo');
        await shot('demo-1');
        for (const button of ['See the new commit', 'See what we found', 'See the fix', 'See the next review']) await page.getByRole('button', { name: button }).click();
        await shot('demo-2', true);
        const shop = `fixture/release-${size}`;
        const file = 'export function latest(orders: string[]) {\n  return orders[orders.length - 1];\n}\n';
        await fakeRepo(shop, {}, { 'src/orders.ts': file, 'src/mail.ts': 'export const from = "shop";\n' });
        await page.goto(`/repos/${shop}/review`);
        await shot('review-first');
        await page.getByRole('button', { name: 'Run first scan' }).click();
        const last = page.getByRole('region', { name: 'Last review' });
        await expect(last).toContainText('Last good review', { timeout: 30_000 });
        await pushTo(shop, { 'src/orders.ts': file.replace('.length - 1]', '.length]') });
        await page.getByRole('button', { name: 'Review changes since last scan' }).click();
        await expect(last).toContainText('1 new problem found.', { timeout: 30_000 });
        await page.getByRole('region', { name: 'Findings' }).getByRole('button', { name: /src\/orders\.ts:2$/ }).click();
        await shot('review-finding', true);
        await page.getByRole('button', { name: 'Generate Fix PR' }).click();
        await expect(page.getByRole('region', { name: 'Suggested change' })).toBeVisible();
        await shot('review-change', true);
        await page.getByRole('button', { name: 'Create pull request' }).click();
        await expect(page.getByRole('article').getByRole('link', { name: 'View PR' })).toBeVisible();
        await shot('review-pr', true);
        await page.goto(`/repos/${shop}/review/agent`);
        await expect(page.getByText('Off. Nothing is watched.')).toBeVisible();
        await shot('agent-off', true);
        await sql("UPDATE subscriptions SET ends_at = now() + interval '5 days' WHERE user_id = $1", [user.id]);
        for (const [name, path] of [['summary', `/repos/${shop}/review/summary`], ['reviews', '/reviews'], ['account', '/account']]) {
            await page.goto(path);
            await page.waitForLoadState('networkidle').catch(() => undefined);
            await shot(name, true);
        }
    });
}
