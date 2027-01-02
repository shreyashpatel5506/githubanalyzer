import { afterAll, beforeAll, beforeEach, expect, vi } from 'vitest';
import { GET as bugsRoute } from '@/app/api/repos/[owner]/[repo]/bugs/route';
import { POST as createRoute } from '@/app/api/repos/[owner]/[repo]/pr/create/route';
import { POST as previewRoute } from '@/app/api/repos/[owner]/[repo]/pr/preview/route';
import { POST as worker } from '@/app/api/workers/scan/route';
import { workerToken } from '@/app/lib/session-token';
import { encryptToken } from '@/app/lib/token-crypto';
import { FakeNetwork, FIXTURE } from './github';
import { ALICE, BOB, db, post, rows, setupBackend, signIn } from './harness';

/** The real GitHub and AI libraries talk to these local fakes over HTTP. */
export const network = new FakeNetwork();
const realFetch = globalThis.fetch;

export const at = (repo: string) => ({ params: Promise.resolve({ owner: 'fixture', repo }) });
export const get = () => new Request('http://localhost:3000/x');
export type Finding = { id: string; fileName: string; line: number; prUrl: string | null; manualFix: string | null };
export const json = async (res: Response | Promise<Response>) => { const answer = await res; return { status: answer.status, ...(await answer.json()) }; };

export const addPlan = (user: string, plan = 'pro') => db.query("INSERT INTO subscriptions (user_id, plan_key, status, started_at) VALUES ($1, $2, 'active', now())", [user, plan]);
export async function runScan(user = ALICE, repo = 'shop', mode = 'full') {
    await db.query("INSERT INTO repositories (github_repo_id, owner_username, name, full_name, owner_user_id) VALUES ($1, 'fixture', $1, 'fixture/' || $1, $2) ON CONFLICT DO NOTHING", [repo, user]);
    const [{ id }] = await rows<{ id: string }>("INSERT INTO repo_scans (repo_id, requested_by_user_id, status, mode) SELECT id, $1, 'pending', $3 FROM repositories WHERE github_repo_id = $2 RETURNING id", [user, repo, mode]);
    expect((await worker(post('/x', { scanId: id }, { authorization: `Bearer ${workerToken()}` }))).status).toBe(200);
    return id;
}
export const bugs = async (repo = 'shop'): Promise<Finding[]> => (await json(bugsRoute(get(), at(repo)))).bugs;
/** A and C are empty catches, B is an await in a loop. */
export async function findings() {
    const all = await bugs();
    const pick = (file: string, line: number) => all.find((bug) => bug.fileName === file && bug.line === line)!;
    return { A: pick('src/orders.ts', 12), B: pick('src/orders.ts', 4), C: pick('src/mail.ts', 4) };
}
export const preview = (scanId: string, issueId: string, extra: object = {}, repo = 'shop') => json(previewRoute(post('/x', { type: 'bug', scanId, issueId, ...extra }), at(repo)));
export const create = (scanId: string, issueId: string, previewId: string, extra: object = {}, repo = 'shop') =>
    json(createRoute(post('/x', { type: 'bug', scanId, issueId, previewId, ...extra }), at(repo)));
export const uses = async (user = ALICE) => Number((await rows<{ pr_creations: number }>('SELECT pr_creations FROM usage_meters WHERE user_id = $1', [user]))[0]?.pr_creations ?? 0);
export const operations = () => rows<{ id: string; status: string }>('SELECT * FROM pull_request_suggestions');

export let shop: ReturnType<FakeNetwork['setRepo']>;
export let scanId: string;
export let all: Awaited<ReturnType<typeof findings>>;
export const useRepo = (repo: typeof shop) => { shop = repo; };

/** A scanned fictional repository for two people with a Pro plan. Alice is signed in. */
export function setupFixtureRepo() {
    setupBackend();
    beforeAll(async () => {
        await network.start();
        Object.assign(process.env, { GROQ_BASE_URL: `${network.url}/ai`, GROQ_API_KEY: 'fake' });
        vi.stubGlobal('fetch', (input: string | URL | Request, init?: RequestInit) => {
            const url = new URL(input instanceof Request ? input.url : input);
            if (url.hostname === '127.0.0.1') return realFetch(input, init);
            if (url.hostname !== 'api.github.com') return Promise.reject(new Error(`Blocked in tests: ${url.hostname}`));
            return realFetch(`${network.url}/github${url.pathname}${url.search}`, init);
        });
    });
    afterAll(() => { network.server.closeAllConnections(); network.server.close(); vi.unstubAllGlobals(); });
    beforeEach(async () => {
        network.repos.clear();
        shop = network.setRepo('fixture/shop', FIXTURE);
        vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        for (const user of [ALICE, BOB]) {
            await addPlan(user);
            await db.query("INSERT INTO github_identities (user_id, github_user_id, username, access_token) VALUES ($1, $1, 'octocat', $2)", [user, encryptToken('gho_fictional')]);
        }
        await signIn(ALICE);
        scanId = await runScan();
        all = await findings();
        shop.prompts.length = 0;
    });
}
