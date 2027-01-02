import { describe, expect, it, vi } from 'vitest';
import { POST as enqueue } from '@/app/api/scan/enqueue/route';
import { POST as worker } from '@/app/api/workers/scan/route';
import { GET as history } from '@/app/api/scan/history/route';
import { POST as createPullRequest } from '@/app/api/repos/[owner]/[repo]/pr/create/route';
import { createAdminClient } from '@/app/lib/supabase';
import { ALICE, BOB, post, rows, setupBackend, signIn } from '../support/harness';

// GitHub is not contacted: the repository lookup only stores the row. The worker is never started.
vi.mock('next/server', async (load) => ({ ...(await load<typeof import('next/server')>()), after: () => undefined }));
vi.mock('@/app/lib/repository', async (load) => ({
    ...(await load<typeof import('@/app/lib/repository')>()),
    upsertRepository: async (owner: string, name: string) => {
        const { data, error } = await createAdminClient().from('repositories')
            .upsert({ github_repo_id: `${owner}/${name}`, owner_username: owner, name, full_name: `${owner}/${name}` }, { onConflict: 'github_repo_id' })
            .select('id').single();
        if (error) throw error;
        return data.id;
    },
}));

setupBackend();
const historyRequest = (query = '') => new Request(`http://localhost:3000/api/scan/history${query}`);
const setPlan = (user: string, plan: string) => rows("INSERT INTO subscriptions (user_id, plan_key, status, started_at) VALUES ($1, $2, 'active', now())", [user, plan]);
const scan = (repo: string, headers = {}) => enqueue(post('/api/scan/enqueue', { repoFullName: repo }, headers));

describe('scan queue', () => {
    it('counts Free scans and stops at the limit', async () => {
        await signIn(ALICE);
        for (let i = 1; i <= 5; i++) expect((await scan(`octocat/repo-${i}`)).status).toBe(200);
        expect((await scan('octocat/repo-6')).status).toBe(403);
        expect(await rows('SELECT id FROM repo_scans')).toHaveLength(5);
    });

    it('a running scan is returned instead of using another credit', async () => {
        await signIn(ALICE);
        const first = await (await scan('octocat/demo')).json();
        const second = await (await scan('octocat/demo')).json();
        expect(second.scanId).toBe(first.scanId);
        expect(await rows('SELECT repo_scans FROM usage_meters')).toEqual([{ repo_scans: 1 }]);
    });

    it('a guest gets one scan, then is asked to sign in', async () => {
        await signIn(null);
        expect((await scan('octocat/demo', { 'x-forwarded-for': '10.0.0.1' })).status).toBe(200);
        const blocked = await scan('octocat/other', { 'x-forwarded-for': '10.0.0.1' });
        expect(blocked.status).toBe(403);
        expect(await blocked.json()).toMatchObject({ isGuestLimit: true });
    });

    it('rejects malformed names and direct worker calls', async () => {
        for (const name of ['', 'octocat', 'a/b/c', 'a/b?x=1']) expect((await scan(name)).status).toBe(400);
        expect((await worker(post('/api/workers/scan', { scanId: 'x' }))).status).toBe(401);
        expect((await worker(post('/api/workers/scan', { scanId: 'x' }, { authorization: 'Bearer wrong' }))).status).toBe(401);
    });

    it('history shows only the own scans', async () => {
        await signIn(ALICE);
        await scan('octocat/private-to-alice');
        await signIn(BOB);
        await setPlan(BOB, 'pro');
        expect(JSON.stringify(await (await history(historyRequest())).json())).not.toContain('private-to-alice');
        await signIn(null);
        expect((await history(historyRequest())).status).toBe(401);
    });

    it('the full history needs a paid plan, following a scan does not', async () => {
        await signIn(ALICE);
        const { scanId } = await (await scan('octocat/demo')).json();
        const locked = await history(historyRequest());
        expect(locked.status).toBe(403);
        expect(await locked.json()).toMatchObject({ code: 'PLAN_REQUIRED' });
        for (const query of [`?scanId=${scanId}`, '?recent=1']) {
            expect((await (await history(historyRequest(query))).json()).scans).toMatchObject([{ id: scanId }]);
        }
        await setPlan(ALICE, 'pro');
        expect((await (await history(historyRequest())).json()).scans).toHaveLength(1);
    });

    it('two starts at the same time run and count one scan', async () => {
        await signIn(ALICE);
        const answers = await Promise.all([1, 2, 3].map(async () => (await scan('octocat/race')).json()));
        expect(new Set(answers.map(({ scanId }) => scanId)).size).toBe(1);
        expect(await rows('SELECT id FROM repo_scans')).toHaveLength(1);
        expect(await rows('SELECT repo_scans FROM usage_meters')).toEqual([{ repo_scans: 1 }]);
    });

    it('pull requests need sign-in and a paid plan', async () => {
        const create = () => createPullRequest(post('/x', { type: 'readme', content: '# Hi' }), { params: Promise.resolve({ owner: 'octocat', repo: 'demo' }) });
        await signIn(null);
        expect((await create()).status).toBe(401);
        await signIn(ALICE);
        expect([401, 403]).toContain((await create()).status);
    });
});
