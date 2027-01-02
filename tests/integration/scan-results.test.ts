import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GET as bugsRoute } from '@/app/api/repos/[owner]/[repo]/bugs/route';
import { GET as detailsRoute } from '@/app/api/repos/[owner]/[repo]/details/route';
import { POST as createPullRequest } from '@/app/api/repos/[owner]/[repo]/pr/create/route';
import { GET as readmeRoute } from '@/app/api/repos/[owner]/[repo]/readme/route';
import { GET as reposRoute } from '@/app/api/repos/route';
import { GET as stats } from '@/app/api/dashboard/stats/route';
import { POST as profileAnalysis } from '@/app/api/profile-analysis/route';
import { POST as scanProfile } from '@/app/api/scanProfile/route';
import { GET as history } from '@/app/api/scan/history/route';
import { POST as worker } from '@/app/api/workers/scan/route';
import { workerToken } from '@/app/lib/session-token';
import { decryptToken, encryptToken } from '@/app/lib/token-crypto';
import { scanRepositoryFiles } from '@/app/lib/scanner/codeScanner';
import { ALICE, BOB, db, post, rows, setupBackend, signIn } from '../support/harness';

/** A small GitHub: one repository whose files, repositories and errors each test sets. */
const github = vi.hoisted(() => ({
    files: {} as Record<string, string>, unreadable: [] as string[], hanging: [] as string[], treeFails: false, repoStatus: 200,
    repoCount: 1, tokens: [] as unknown[], writes: [] as string[], prFails: false,
}));
const ai = vi.hoisted(() => ({ prompts: [] as string[], answer: '' as string | Error }));

vi.mock('octokit', () => {
    const fail = (status: number) => Object.assign(new Error(`GitHub ${status}`), { status });
    const repo = (id = 1, name = 'demo') => ({
        id, name, full_name: `octocat/${name}`, owner: { login: 'octocat' }, private: false, default_branch: 'main', language: 'TypeScript',
    });
    class Octokit {
        constructor({ auth }: { auth?: string } = {}) { github.tokens.push(auth); }
        graphql = async () => ({ repository: { open: { totalCount: 4 }, closed: { totalCount: 5 }, merged: { totalCount: 60 } } });
        paginate = async () => [];
        rest = {
            repos: {
                get: async () => { if (github.repoStatus !== 200) throw fail(github.repoStatus); return { data: repo() }; },
                getContent: async ({ path }: { path: string }) => {
                    if (github.hanging.includes(path)) await new Promise(() => undefined);
                    if (github.unreadable.includes(path)) throw fail(500);
                    if (!(path in github.files)) throw fail(404);
                    return { data: { content: Buffer.from(github.files[path]).toString('base64'), encoding: 'base64', sha: 'sha' } };
                },
                getReadme: async () => { if (!github.files['README.md']) throw fail(404); return { data: { content: Buffer.from(github.files['README.md']).toString('base64') } }; },
                getCommitActivityStats: async () => ({ data: [{ week: Date.now() / 1000 - 86400, total: 3 }] }),
                getContributorsStats: async () => ({ data: [{ author: { login: 'octocat' }, weeks: [{ w: 1, c: 50 }, { w: Date.now() / 1000 - 86400, c: 3 }] }] }),
                listForAuthenticatedUser: async ({ page }: { page: number }) => ({
                    data: Array.from({ length: github.repoCount }, (_, i) => repo(i + 1, i ? `repo-${i}` : 'demo')).slice((page - 1) * 100, page * 100),
                }),
                createOrUpdateFileContents: async ({ content }: { content: string }) => { github.writes.push(Buffer.from(content, 'base64').toString()); },
            },
            git: {
                getTree: async () => {
                    if (github.treeFails) throw fail(401);
                    return { data: { tree: Object.entries(github.files).map(([path, text]) => ({ type: 'blob', path, size: text.length, sha: path })) } };
                },
                getRef: async () => ({ data: { object: { sha: 'sha' } } }), createRef: async () => ({}),
            },
            issues: { listForRepo: async () => ({ data: [] }) },
            pulls: {
                list: async () => ({ data: [] }),
                create: async () => { if (github.prFails) throw fail(403); return { data: { html_url: 'https://github.com/octocat/demo/pull/1', number: 1 } }; },
            },
        };
    }
    return { Octokit };
});
vi.mock('@/app/lib/ai-client', () => ({
    runAI: async (prompt: string) => {
        ai.prompts.push(prompt);
        if (ai.answer instanceof Error) throw ai.answer;
        return ai.answer;
    },
}));
const reviews = vi.hoisted(() => ({ answer: '' }));
vi.mock('@/app/lib/ai/groq', () => ({ callGroqWithRetry: async () => reviews.answer }));

setupBackend();

describe('scan time limit', () => {
    afterEach(() => { github.hanging = []; github.files = {}; });

    it('keeps what was read in time, and fails when that is less than half', async () => {
        github.files = { 'a.ts': BUG, 'b.ts': BUG, 'c.ts': BUG };
        github.hanging = ['b.ts'];
        expect(await scanRepositoryFiles('octocat', 'demo', { timeLimitMs: 200 }))
            .toMatchObject({ filesAnalyzed: 2, timedOut: true, incomplete: false });
        github.hanging = ['a.ts', 'b.ts'];
        expect(await scanRepositoryFiles('octocat', 'demo', { timeLimitMs: 200 })).toMatchObject({ timedOut: true, incomplete: true });
        github.hanging = [];
        expect(await scanRepositoryFiles('octocat', 'demo')).toMatchObject({ filesAnalyzed: 3, timedOut: false, incomplete: false });
    });
});

const BUG = 'export function load() {\n  try { return 1; } catch (error) {}\n}\n';
const params = { params: Promise.resolve({ owner: 'octocat', repo: 'demo' }) };
const get = (path = '/x') => new Request(`http://localhost:3000${path}`);
const status = (id: string) => rows('SELECT status, error_message FROM repo_scans WHERE id = $1', [id]).then(([row]) => row);
const usage = () => rows('SELECT repo_scans FROM usage_meters WHERE user_id = $1', [ALICE]).then(([row]) => row?.repo_scans);

async function addScan(userId = ALICE, createdAt = new Date()) {
    await db.query("INSERT INTO repositories (github_repo_id, owner_username, name, full_name, owner_user_id) VALUES ('1', 'octocat', 'demo', 'octocat/demo', $1) ON CONFLICT DO NOTHING", [userId]);
    const [{ id }] = await rows<{ id: string }>("INSERT INTO repo_scans (repo_id, requested_by_user_id, status, created_at) SELECT id, $1, 'pending', $2 FROM repositories WHERE github_repo_id = '1' RETURNING id", [userId, createdAt]);
    return id;
}
async function runScan() {
    const id = await addScan();
    const res = await worker(post('/api/workers/scan', { scanId: id }, { authorization: `Bearer ${workerToken()}` }));
    return { id, res };
}
const setPlan = (plan: string) => db.query("INSERT INTO subscriptions (user_id, plan_key, status, started_at) VALUES ($1, $2, 'active', now())", [ALICE, plan]);

beforeEach(async () => {
    Object.assign(github, { files: { 'src/a.ts': BUG }, unreadable: [], treeFails: false, repoStatus: 200, repoCount: 1, tokens: [], writes: [], prFails: false });
    reviews.answer = '## Overall Verdict\nJunior profile';
    Object.assign(ai, { prompts: [], answer: '## Overall Verdict\nGood start.\n## Project Trajectory Scores\nSecurity: 3/10\n' });
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    await signIn(ALICE);
    await db.query("INSERT INTO github_identities (user_id, github_user_id, username, access_token) VALUES ($1, '9', 'octocat', $2)", [ALICE, encryptToken('gho_secret')]);
});

describe('scan worker', () => {
    it('stores real findings and gives them to the AI', async () => {
        const { id, res } = await runScan();
        expect(res.status).toBe(200);
        expect(await status(id)).toMatchObject({ status: 'completed' });
        expect(github.tokens).toContain('gho_secret');
        expect(ai.prompts[0]).toContain('src/a.ts:2');
        const [{ metrics }] = await rows<{ metrics: { scores: unknown } }>('SELECT metrics FROM scan_snapshots');
        expect(metrics.scores).toMatchObject({ security: 3, documentation: null });
    });
    it('never invents findings, and gives the credit back once', async () => {
        for (const change of [{ treeFails: true }, { files: { 'a.png': 'x' } }, { unreadable: ['src/a.ts'] }]) {
            Object.assign(github, { files: { 'src/a.ts': BUG }, treeFails: false, unreadable: [] }, change);
            await db.query('DELETE FROM usage_meters');
            await db.query("INSERT INTO usage_meters (user_id, period_start, period_end, repo_scans) VALUES ($1, date_trunc('month', now()), date_trunc('month', now()) + interval '1 month', 2)", [ALICE]);
            const { id, res } = await runScan();
            expect(res.status).toBe(500);
            expect((await status(id)).status).toBe('failed');
            expect(await usage()).toBe(1);
            await worker(post('/api/workers/scan', { scanId: id }, { authorization: `Bearer ${workerToken()}` }));
        }
        expect(ai.prompts).toEqual([]);
        expect(await rows('SELECT id FROM bugs')).toEqual([]);
    });
    it('works without the AI', async () => {
        ai.answer = new Error('down');
        const { id } = await runScan();
        expect((await status(id)).status).toBe('completed');
        expect(JSON.stringify(await rows('SELECT metrics FROM scan_snapshots'))).toContain('Scanned 1 files: 1 bugs');
    });
    it('closes an interrupted scan when the history is read', async () => {
        const id = await addScan(ALICE, new Date(Date.now() - 16 * 60_000));
        const running = await addScan();
        await history(get('/api/scan/history'));
        expect([(await status(id)).status, (await status(running)).status]).toEqual(['failed', 'pending']);
    });
});

describe('repository pages', () => {
    it('an unscanned repository has no scores', async () => {
        const details = await (await detailsRoute(get(), params)).json();
        expect(details).toMatchObject({ scan: { scanned: false }, stats: { overall_score: null }, aiAnalysis: { scores: { security: null } } });
        expect(details).toMatchObject({ pull_requests: { open: 4, closed: 5, merged: 60 }, commit_analytics: { contributors: [{ author: 'octocat', commits: 3 }] } });
    });
    it('shows results, a failed newer scan, and a running scan', async () => {
        await runScan();
        github.treeFails = true;
        await runScan();
        let details = await (await detailsRoute(get(), params)).json();
        expect(details).toMatchObject({ scan: { scanned: true, running_scan_id: null }, stats: { bugs: 1 } });
        expect(details.scan.last_error).toContain('could not read');
        const id = await addScan();
        details = await (await detailsRoute(get(), params)).json();
        expect(details.scan).toMatchObject({ scanned: true, running_scan_id: id, last_error: null });
        const { repos } = await (await reposRoute()).json();
        expect(repos).toMatchObject([{ scanned: true, scanStatus: 'pending', stats: { bugs: 1 } }]);
    });
    it('a missing repository and a GitHub failure look different', async () => {
        github.repoStatus = 404;
        expect((await detailsRoute(get(), params)).status).toBe(404);
        github.repoStatus = 500;
        expect((await detailsRoute(get(), params)).status).toBe(502);
    });
    it('a clean scan is not the same as no scan', async () => {
        await setPlan('pro');
        expect((await (await bugsRoute(get(), params)).json()).scannedAt).toBeUndefined();
        github.files = { 'src/a.ts': 'export const a = 1;\n' };
        await runScan();
        expect(await (await bugsRoute(get(), params)).json()).toMatchObject({ bugs: [], scannedAt: expect.any(String) });
    });
    it('lists more than 100 repositories', async () => {
        github.repoCount = 230;
        expect((await (await reposRoute()).json()).repos).toHaveLength(230);
    });
    it('the dashboard counts a rescanned repository once', async () => {
        await runScan();
        await runScan();
        expect(await (await stats()).json()).toMatchObject({ bugsFound: 1 });
    });
});

describe('README and pull requests', () => {
    const create = (body: object) => createPullRequest(post('/x', body), params);
    beforeEach(() => setPlan('pro'));

    it('keeps the generated README next to the one on GitHub', async () => {
        github.files['README.md'] = '# Old';
        await addScan();
        await db.query("INSERT INTO readme_generations (repo_id, generated_by_user_id, content) SELECT id, $1, '# New' FROM repositories", [ALICE]);
        expect(await (await readmeRoute(get(), params)).json()).toEqual({ readme: '# Old', generated: '# New' });
    });
    it('reports a failed pull request as a failure', async () => {
        await addScan();
        expect(await (await create({ type: 'readme', content: '# Hi' })).json()).toMatchObject({ success: true, pr_url: expect.stringContaining('/pull/1') });
        github.prFails = true;
        // The same text again would return the pull request above.
        const failed = await create({ type: 'readme', content: '# Hi again' });
        expect(failed.status).toBe(502);
        expect((await failed.json()).error).toContain('write access');
        await db.query('DELETE FROM github_identities');
        expect((await create({ type: 'readme', content: '# Hi' })).status).toBe(401);
    });
});

describe('public AI and profile scans', () => {
    const review = (ip: string) => profileAnalysis(post('/x', { profile: { username: 'octocat' }, repos: [] }, { 'x-forwarded-for': ip }));
    it('guests keep the review, up to a limit per address', async () => {
        await signIn(null);
        expect((await review('10.0.0.1')).status).toBe(200);
        await db.query('UPDATE usage_meters SET deep_scans = 60');
        expect((await review('10.0.0.1')).status).toBe(429);
        expect((await review('10.0.0.2')).status).toBe(200);
    });
    it('never invents a score', async () => {
        reviews.answer = '## Overall Verdict\nJunior profile\n## Health Scores (0-10)\nConsistency: 7/10\nOpen Source: 2';
        const { analysis } = await (await review('10.0.0.3')).json();
        expect(analysis.scores).toEqual({ consistency: 7, projectQuality: null, openSource: 4, documentation: null, branding: null, hiringReadiness: null });
        reviews.answer = 'I am sorry, I cannot do that.';
        expect((await review('10.0.0.3')).status).toBe(500);
    });
    it('profile scans need sign-in, follow the plan and keep their owner', async () => {
        let id = 1;
        vi.stubGlobal('fetch', new Proxy(fetch, {
            apply: (real, self, [url, init]) => String(url).includes('api.github.com')
                ? Promise.resolve(Response.json(String(url).includes('/repos') ? [] : { id, login: `user-${id}` }))
                : Reflect.apply(real, self, [url, init]),
        }));
        const scan = () => scanProfile(post('/x', { username: 'octocat' }));
        await signIn(null);
        expect((await scan()).status).toBe(401);
        await signIn(ALICE);
        expect([(await scan()).status, (await scan()).status]).toEqual([200, 200]);
        await signIn(BOB);
        expect((await scan()).status).toBe(200);
        expect(await rows('SELECT scanned_by_user_id FROM scanned_profiles')).toEqual([{ scanned_by_user_id: ALICE }]);
        await signIn(ALICE);
        id = 2;
        expect((await scan()).status).toBe(403);
        vi.unstubAllGlobals();
    });
});

describe('GitHub tokens', () => {
    it('reads encrypted and older plain tokens', () => {
        const stored = encryptToken('gho_secret');
        expect(stored).not.toContain('gho_secret');
        expect([decryptToken(stored), decryptToken('gho_plain'), decryptToken(null)]).toEqual(['gho_secret', 'gho_plain', null]);
        expect(decryptToken(`${stored.slice(0, -4)}AAAA`)).toBeNull();
    });
});
