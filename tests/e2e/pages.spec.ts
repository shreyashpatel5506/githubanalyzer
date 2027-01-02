import { mkdirSync } from 'node:fs';
import type { Page } from '@playwright/test';
import { expect, sql, test } from '../support/browser';

const PROFILE = {
    profile: { username: 'octocat', name: 'Octo Cat', bio: 'Test profile', avatarUrl: '/default-avatar.svg', followers: 1, following: 2, publicRepos: 3, profileUrl: 'https://github.com/octocat', createdAt: '2011-01-25T18:44:36Z' },
    repos: [], pullRequests: { total: 3, open: 1, merged: 2, closed: 0 }, recentActivity: { commits: 5, activeRepositories: 1 },
};
const ANALYSIS = {
    analysis: {
        verdict: { level: 'Junior', summary: 'Solid start.' }, missing: '- Tests', plan: 'Week 1: add tests', recruiter: '- Yes', raw: '',
        scores: { consistency: 6, projectQuality: 6, openSource: 5, documentation: 5, branding: 5, hiringReadiness: 6 },
    },
};
const REPOS = { repos: [{ id: '1', owner_username: 'octocat', name: 'a-repository-with-quite-a-long-name', full_name: 'octocat/a-repository-with-quite-a-long-name', language: 'TypeScript', stars: 1, forks: 2, scanned: true, last_pushed_at: '2026-12-01T00:00:00Z', lastScanDate: '2026-12-01T00:00:00Z', stats: { code_smells: 1, bugs: 2, security_issues: 3 } }] };

async function mockGitHub(page: Page) {
    await page.route('**/api/repos', (route) => route.fulfill({ json: REPOS }));
    await page.route('**/api/github', (route) => route.fulfill({ json: PROFILE }));
    await page.route('**/api/profile-analysis', (route) => route.fulfill({ json: ANALYSIS }));
}

for (const width of [320, 375, 390, 425, 768, 1024, 1280, 1440, 1920]) {
    test(`pages fit a ${width}px screen`, async ({ page, newUser }) => {
        test.setTimeout(120_000);
        await newUser('pro');
        await mockGitHub(page);
        await page.setViewportSize({ width, height: 800 });
        const shots = process.env.SCREENSHOT_DIR;
        if (shots) mkdirSync(shots, { recursive: true });

        const check = async (name: string) => {
            const excess = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
            if (shots) await page.screenshot({ path: `${shots}/${name}-${width}.png`, fullPage: name !== 'checkout' });
            expect.soft(excess, `${name} scrolls sideways by ${excess}px`).toBeLessThanOrEqual(0);
        };
        for (const [path, text] of [
            ['/', 'See what changed. Fix one issue at a time.'], ['/plans', 'Compare Features'], ['/dashboard', 'Welcome back'],
            ['/profile', 'Usage & Limits'], ['/history', 'No Scan History'], ['/repos', 'a-repository-with-quite-a-long-name'],
            ['/?user=octocat', 'Solid start.'],
        ]) {
            await page.goto(path);
            await expect(page.getByText(text).first()).toBeVisible();
            await page.waitForTimeout(600);
            await check(path === '/?user=octocat' ? 'result' : path.slice(1) || 'home');
        }
        await page.goto('/pricing');
        await expect(page.getByRole('button', { name: 'Choose Pro Plus' })).toBeEnabled();
        await page.waitForTimeout(600);
        await check('pricing');
        await page.getByRole('button', { name: 'Choose Pro Plus' }).click();
        await expect(page.getByRole('button', { name: 'Pay with PayPal' })).toBeVisible();
        await expect(page.getByRole('button', { name: 'Close', exact: true })).toBeInViewport();
        await check('checkout');
    });
}

test('mobile menu opens, shows the plan and closes', async ({ page, newUser }) => {
    await newUser('pro_plus');
    await page.setViewportSize({ width: 320, height: 640 });
    await page.goto('/pricing');
    await page.getByRole('button', { name: 'Open menu' }).click();
    await expect(page.getByRole('navigation').getByText('PRO+')).toBeInViewport();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('button', { name: 'Open menu' })).toBeVisible();
});

test('guests get a sign-in message instead of broken pages', async ({ page }) => {
    await page.goto('/dashboard');
    await expect(page.getByText('Sign in to access your dashboard')).toBeVisible();
    await page.goto('/history');
    await expect(page.getByText('Sign in with GitHub to see your scan history.')).toBeVisible();
    await page.goto('/profile');
    await expect(page).toHaveURL('/');
});

test('dashboard and history show real scans', async ({ page, newUser }) => {
    const user = await newUser('pro');
    const [{ id }] = await sql("INSERT INTO repositories (github_repo_id, owner_username, name, full_name) VALUES ($1, 'octocat', 'demo', 'octocat/demo') RETURNING id", [user.id]);
    await sql("INSERT INTO repo_scans (repo_id, requested_by_user_id, status) VALUES ($1, $2, 'processing')", [id, user.id]);
    await page.goto('/dashboard');
    await expect(page.getByRole('link', { name: /octocat\/demo/ })).toContainText('processing');
    await page.goto('/history');
    await expect(page.getByText('PROCESSING')).toBeVisible();
});

test('a Free user sees recent scans, but the full history is locked', async ({ page, newUser }) => {
    const user = await newUser();
    const [{ id }] = await sql("INSERT INTO repositories (github_repo_id, owner_username, name, full_name) VALUES ($1, 'octocat', 'demo', 'octocat/demo') RETURNING id", [user.id]);
    await sql("INSERT INTO repo_scans (repo_id, requested_by_user_id, status) VALUES ($1, $2, 'processing')", [id, user.id]);
    await page.goto('/dashboard');
    await expect(page.getByRole('link', { name: /octocat\/demo/ })).toContainText('processing');
    await page.goto('/history');
    await expect(page.getByText('Scan History is locked on the Free plan')).toBeVisible();
    await expect(page.getByRole('main').getByRole('link', { name: 'View plans' })).toHaveAttribute('href', '/pricing');
    if (process.env.SCREENSHOT_DIR) await page.screenshot({ path: `${process.env.SCREENSHOT_DIR}/history-locked.png` });
});

test('a search is loaded and analyzed once', async ({ page, newUser }) => {
    await newUser();
    await mockGitHub(page);
    const calls: string[] = [];
    page.on('request', (request) => { if (/api\/(github|profile-analysis)$/.test(request.url())) calls.push(new URL(request.url()).pathname); });
    await page.goto('/?user=octocat');
    await expect(page.getByText('Solid start.').first()).toBeVisible();
    await page.waitForTimeout(1000);
    expect(calls).toEqual(['/api/github', '/api/profile-analysis']);
});

test('a late AI review never replaces a newer page', async ({ page, newUser }) => {
    await newUser();
    await mockGitHub(page);
    let release = () => {};
    const gate = new Promise<void>((done) => { release = done; });
    await page.route('**/api/profile-analysis', async (route) => { await gate; await route.fallback(); });
    await page.goto('/?user=octocat');
    await expect(page.getByText('AI Analysis in progress')).toBeVisible();
    await page.getByRole('button', { name: 'New Analysis' }).click();
    const answered = page.waitForResponse('**/api/profile-analysis');
    release();
    await answered;
    await page.waitForTimeout(500);
    await expect(page.getByRole('link', { name: 'Scan my repository' })).toBeVisible();
    await expect(page.getByText('Solid start.')).toHaveCount(0);
    expect(await page.evaluate(() => localStorage.getItem('githubData'))).toBeNull();
});

test('damaged saved data does not break the home page', async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem('githubData', '{broken'));
    await page.goto('/');
    await expect(page.getByRole('heading', { level: 1, name: 'See what changed. Fix one issue at a time.' })).toBeVisible();
});

for (const name of ['bugs', 'security', 'code-smells']) {
    test(`${name} page recovers when a scan cannot start`, async ({ page, newUser }) => {
        await newUser('pro');
        await page.route('**/api/scan/enqueue', (route) => route.fulfill({ status: 403, json: { error: 'Monthly usage limit reached' } }));
        await page.goto(`/repos/octocat/demo/${name}`);
        await page.getByRole('button', { name: /scan/i }).first().click();
        await expect(page.getByText('Monthly usage limit reached')).toBeVisible();
        await expect(page.getByRole('button', { name: /scan/i }).first()).toBeEnabled();
    });
}

test('a Free user is offered an upgrade on a paid page', async ({ page, newUser }) => {
    await newUser();
    await page.goto('/repos/octocat/demo/bugs');
    await expect(page.getByText('Upgrade Required')).toBeVisible();
});

test('sign out ends the session', async ({ page, newUser }) => {
    await newUser();
    await page.goto('/profile');
    await expect(page.getByRole('main').getByText('Test Person')).toBeVisible();
    await page.getByRole('button', { name: 'Sign Out' }).click();
    await expect(page).toHaveURL('/');
    await expect(page.getByRole('link', { name: 'Continue with GitHub' }).first()).toBeVisible();
    expect((await page.request.get('/api/profile')).status()).toBe(401);
});

test('signing in with another account replaces the old plan in every open tab', async ({ page, context, newUser }) => {
    await newUser('pro_plus');
    await page.goto('/profile');
    await expect(page.getByRole('main').getByText('PRO+', { exact: true })).toBeVisible();

    const second = await newUser(null);
    const newTab = await context.newPage();
    await newTab.goto('/profile');
    await expect(newTab.getByRole('main').getByText('FREE', { exact: true })).toBeVisible();
    expect((await (await page.request.get('/api/auth/session')).json()).user.userId).toBe(second.id);

    // Coming back to the first tab, which was opened by the first account.
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await expect(page.getByRole('main').getByText('FREE', { exact: true })).toBeVisible();
    await expect(page.getByText('PRO+', { exact: true })).toHaveCount(0);
});

test('a saved analysis is not shown to another account', async ({ page, newUser }) => {
    await mockGitHub(page);
    await newUser('pro_plus');
    await page.goto('/?user=octocat');
    await expect(page.getByText('Solid start.').first()).toBeVisible();
    await newUser(null);
    await page.goto('/');
    await page.waitForTimeout(2000); // the saved data is read after the sign-in state is known
    await expect(page.getByRole('heading', { level: 1, name: 'See what changed. Fix one issue at a time.' })).toBeVisible();
    await expect(page.getByText('Octo Cat')).toHaveCount(0);
});

test('signing in lets the person choose the GitHub account', async ({ page }) => {
    const response = await page.request.get('/api/auth/github/start?next=/pricing', { maxRedirects: 0 });
    expect(new URL(response.headers().location).searchParams.get('prompt')).toBe('select_account');
});

test('a guest can try the sample report without any scan or AI call', async ({ page }) => {
    const calls: string[] = [];
    page.on('request', (request) => {
        const path = new URL(request.url()).pathname;
        if (path.startsWith('/api/') && path !== '/api/auth/session') calls.push(path);
    });
    await page.goto('/');
    await expect(page).toHaveTitle('ClarityCode | GitHub Bug Scanner & AI README Generator');
    await expect(page.locator('meta[name="description"]')).toHaveAttribute('content', /GitHub bug scanner.*code smells.*AI README generator/);

    const sample = page.getByRole('region', { name: /sample GitHub bug scan and AI README/ });
    await expect(sample.getByText('SAMPLE REPORT')).toBeVisible();
    await expect(sample.getByText('Empty catch block')).toBeVisible();
    await expect(sample.getByText('# demo-shop')).toBeHidden();
    const shots = process.env.SCREENSHOT_DIR;
    if (shots) await page.screenshot({ path: `${shots}/guest-bugs.png`, fullPage: true });
    await sample.getByRole('button', { name: 'AI README' }).click();
    await expect(sample.getByText('# demo-shop')).toBeVisible();
    await expect(sample.getByText('Empty catch block')).toBeHidden();
    if (shots) await page.screenshot({ path: `${shots}/guest-readme.png`, fullPage: true });
    await expect(sample.getByRole('link', { name: 'Try it on your own repository' })).toHaveAttribute('href', '/api/auth/github/start?next=/repos');
    expect(calls).toEqual([]);
});
