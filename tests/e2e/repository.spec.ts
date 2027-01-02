import { mkdirSync } from 'node:fs';
import type { Page } from '@playwright/test';
import { connectGitHub, expect, fakeRepo, test } from '../support/browser';

const details = (scan: object = {}, scores: number | null = null) => ({
    id: '1', name: 'demo', full_name: 'octocat/demo', description: 'Demo', owner_username: 'octocat', language: 'TypeScript', is_private: false,
    stars: 1, forks: 2, watchers: 1, open_issues: 0, homepage: '', topics: [], created_at: '2026-01-01T00:00:00Z', last_pushed_at: '2026-12-01T00:00:00Z', default_branch: 'main', size: 5,
    scan: { scanned: false, scanned_at: null, running_scan_id: null, last_error: null, ...scan },
    stats: { code_smells: 0, bugs: 0, security_issues: 0, overall_score: scores && scores * 10, has_readme: true },
    pull_requests: { open: 1, closed: 0, merged: 60 }, commit_analytics: { monthly: [], yearly: [], contributors: [] },
    aiAnalysis: { summary: null, healthScore: null, scores: { maintainability: scores, security: scores, performance: null, documentation: scores, testing: scores }, sections: {} },
});
const FINDING = { id: 'b1', fileName: 'src/a.ts', line: 3, severity: 'critical', explanation: 'eval used', suggestedFix: 'Remove it' };

/** Answers in order and repeats the last one. */
const answers = (page: Page, url: string, list: Array<{ status?: number; json: unknown }>) => {
    let index = 0;
    return page.route(url, (route) => route.fulfill(list[Math.min(index++, list.length - 1)]));
};
async function noSidewaysScroll(page: Page, name: string) {
    const shots = process.env.SCREENSHOT_DIR;
    if (shots) {
        mkdirSync(shots, { recursive: true });
        await page.waitForTimeout(700);
        await page.screenshot({ path: `${shots}/${name}.png`, fullPage: true });
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
}

test('an unscanned repository shows no scores, and a scan fills the page by itself', async ({ page, newUser }) => {
    await newUser('pro');
    let finished = false;
    await page.route('**/api/repos/octocat/demo/details', (route) => route.fulfill({ json: finished ? details({ scanned: true, scanned_at: '2026-12-26T00:00:00Z' }, 8) : details() }));
    await answers(page, '**/api/repos/octocat/demo/readme', [{ json: { readme: '# Old', generated: null } }]);
    await answers(page, '**/api/scan/enqueue', [{ json: { scanId: 's1' } }]);
    let polls = 0;
    await page.route('**/api/scan/history?scanId=s1', (route) => {
        finished = ++polls > 1;
        return route.fulfill({ json: { scans: [{ status: finished ? 'completed' : 'processing' }] } });
    });

    await page.goto('/repos/octocat/demo');
    await expect(page.getByRole('link', { name: 'Generate README' })).toHaveAttribute('href', '/repos/octocat/demo/readme');
    await expect(page.getByText('Not Scanned')).toBeVisible();
    await page.goto('/repos/octocat/demo/deep-analysis');
    await expect(page.getByText('not scanned yet')).toBeVisible();
    await expect(page.getByText('7.0/10')).toHaveCount(0);
    await noSidewaysScroll(page, 'unscanned');
    await page.getByRole('button', { name: 'Run Deep Analysis' }).click();
    await expect(page.getByText('8.0/10').first()).toBeVisible({ timeout: 20_000 });
    await expect(page.getByText('No Issues Found')).toBeVisible();
});

test('a repository that cannot load is not called missing', async ({ page, newUser }) => {
    await newUser('pro');
    await answers(page, '**/api/repos/octocat/demo/details', [{ status: 502, json: { error: 'GitHub is down.' } }]);
    await page.goto('/repos/octocat/demo');
    await expect(page.getByText('Could Not Load Repository')).toBeVisible();
    await expect(page.getByText('GitHub is down.')).toBeVisible();
});

for (const [path, key, clean] of [['bugs', 'bugs', 'No bugs found'], ['security', 'issues', 'No security issues found'], ['code-smells', 'smells', 'No code smells found']]) {
    test(`${path} page tells unscanned, clean, failed and found apart`, async ({ page, newUser }) => {
        await newUser('pro');
        const scannedAt = '2026-12-26T00:00:00Z';
        await answers(page, `**/api/repos/octocat/demo/${path}`, [{ json: { [key]: [FINDING], scannedAt } }]);
        await page.goto(`/repos/octocat/demo/${path}`);
        await expect(page.getByText('eval used')).toBeVisible();
        await noSidewaysScroll(page, path);
        for (const [answer, text] of [
            [{ json: { [key]: [] } }, 'No Scan Results Yet'], [{ json: { [key]: [], scannedAt } }, clean], [{ status: 500, json: { error: 'Database down' } }, 'Could not load results'],
        ] as const) {
            await page.unrouteAll();
            await answers(page, `**/api/repos/octocat/demo/${path}`, [answer]);
            await page.reload();
            await expect(page.getByRole('heading', { name: text })).toBeVisible();
        }
    });
}

test('README page keeps the generated text and shows a failed pull request', async ({ page, newUser }) => {
    await newUser('pro');
    await answers(page, '**/api/repos/octocat/demo/readme', [{ json: { readme: '# Old', generated: null } }]);
    await answers(page, '**/api/readme/generate', [{ json: { content: '# New' } }]);
    await answers(page, '**/api/repos/octocat/demo/pr/create', [{ status: 502, json: { error: 'GitHub did not allow this.' } }]);
    await page.goto('/repos/octocat/demo/readme');
    await expect(page.getByText('Current README on GitHub')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Create PR' })).toBeDisabled();
    await page.getByRole('button', { name: 'Generate README' }).click();
    await expect(page.getByText('# New')).toBeVisible();
    await page.getByRole('button', { name: 'Create PR' }).click();
    await expect(page.getByRole('main').getByRole('alert')).toHaveText('GitHub did not allow this.');
    await expect(page.getByRole('link', { name: 'View PR' })).toHaveCount(0);
    await page.route('**/api/repos/octocat/demo/pr/create', (route) => route.fulfill({ json: { success: true, pr_url: 'https://github.com/octocat/demo/pull/7' } }));
    await page.getByRole('button', { name: 'Create PR' }).click();
    await expect(page.getByRole('link', { name: 'View PR' })).toHaveAttribute('href', /pull\/7$/);
    await expect(page.getByRole('main').getByRole('alert')).toHaveCount(0);
    // New text has no pull request yet.
    await page.getByRole('button', { name: 'Regenerate README' }).click();
    await expect(page.getByRole('button', { name: 'Create PR' })).toBeEnabled();
});

test('the earlier menu links and the Deep Analysis button are still there and work', async ({ page, newUser }) => {
    const user = await newUser('pro');
    await connectGitHub(user.id);
    const name = `fixture/keep-${Date.now()}`;
    await fakeRepo(name, {}, { 'src/app.ts': 'export const app = 1;\n' });
    for (const [link, path] of [['Dashboard', '/dashboard'], ['History', '/history'], ['Pricing', '/pricing'], ['Repositories', '/repos']]) {
        await page.goto('/');
        await page.getByRole('banner').getByRole('link', { name: link, exact: true }).click();
        await expect(page).toHaveURL(path);
    }
    await page.route('**/api/repos', (route) => route.fulfill({ json: { repos: [{ id: '1', owner_username: 'fixture', name: name.split('/')[1], full_name: name, language: 'TypeScript', stars: 0, forks: 0, scanned: false, stats: null }] } }));
    await page.goto('/repos');
    await expect(page.getByRole('link', { name: 'First review' })).toBeVisible();
    await page.getByRole('button', { name: 'Deep Analysis' }).click();
    await expect(page).toHaveURL(`/repos/${name}/deep-analysis`);
});
