import { expect, test } from '../support/browser';

test('every public page has its own title, description, address, share picture and one main heading', async ({ page, request }) => {
    const sitemap = await (await request.get('/sitemap.xml')).text();
    const paths = [...sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)].map(([, url]) => new URL(url).pathname);
    expect(paths.length).toBe(12);
    const titles = new Set<string>(), descriptions = new Set<string>();
    for (const path of paths) {
        // The HTML of the server, as a search engine reads it, without running any script.
        const html = await (await request.get(path)).text();
        await page.setContent(html.replace(/<script(?![^>]*ld\+json)[\s\S]*?<\/script>/g, ''));
        const at = (selector: string, name: string) => page.locator(selector).first().getAttribute(name);
        titles.add(await page.title());
        descriptions.add((await at('meta[name=description]', 'content'))!);
        expect(new URL((await at('link[rel=canonical]', 'href'))!).pathname, path).toBe(path);
        expect(await at('meta[property="og:image"]', 'content'), path).toContain('/opengraph-image');
        expect(await page.locator('h1').count(), path).toBe(1);
        expect(await page.locator('meta[name=robots]').getAttribute('content'), path).not.toContain('noindex');
        for (const data of await page.locator('script[type="application/ld+json"]').allTextContents()) JSON.parse(data);
    }
    expect([titles.size, descriptions.size]).toEqual([paths.length, paths.length]);
    const picture = await request.get('/opengraph-image');
    expect([picture.status(), picture.headers()['content-type']]).toEqual([200, 'image/png']);
});

test('private pages stay out of search results, and an unknown guide is not found', async ({ request }) => {
    for (const path of ['/account', '/reviews', '/repos', '/dashboard', '/history', '/profile']) expect(await (await request.get(path)).text(), path).toMatch(/<meta name="robots" content="noindex/);
    expect((await request.get('/guides/nothing-here')).status()).toBe(404);
});

test('guides can be read on a small phone and lead to the sample', async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 700 });
    await page.goto('/');
    await page.getByRole('contentinfo').getByRole('link', { name: 'Guides' }).click();
    await page.getByRole('link', { name: 'Why items[items.length] is undefined in JavaScript' }).click();
    await expect(page.getByRole('heading', { level: 1 })).toContainText('items[items.length]');
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
    await page.getByRole('link', { name: 'Try a sample review' }).click();
    await expect(page).toHaveURL('/demo');
});
