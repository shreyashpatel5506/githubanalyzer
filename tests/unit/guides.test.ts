import { describe, expect, it } from 'vitest';
import { GUIDES } from '@/app/lib/guides';
import { detectSmells } from '@/app/lib/scanner/smellDetectors';

describe.each(GUIDES)('guide $slug', ({ title, description, sections }) => {
    it('has a title and description that fit in a search result', () => {
        expect(title.length).toBeLessThanOrEqual(65);
        expect(description.length).toBeGreaterThan(70);
        expect(description.length).toBeLessThanOrEqual(160);
    });
    const examples = sections.filter(({ code }) => code);
    if (examples.length > 0) it('shows mistakes our scanner finds, and fixes it accepts', () => {
        for (const { heading, code, rule } of examples) {
            const found = detectSmells(`${code}\n`, 'src/example.ts').smells.map(({ id }) => id);
            expect(found, heading).toEqual(rule ? [rule] : []);
        }
    });
});
it('every guide has its own address', () => expect(new Set(GUIDES.map(({ slug }) => slug)).size).toBe(GUIDES.length));
it('links point to our own site when no address is set', async () => {
    const { vi } = await import('vitest');
    vi.stubEnv('NEXT_PUBLIC_SITE_URL', '');
    vi.stubEnv('NEXT_PUBLIC_APP_URL', '');
    const { default: sitemap } = await import('@/app/sitemap');
    const urls = sitemap().map(({ url }) => url);
    vi.unstubAllEnvs();
    expect(urls).toHaveLength(12);
    expect(urls.every((url) => url.startsWith('https://gitprofileai.vercel.app/'))).toBe(true);
});
