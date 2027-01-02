import { expect, it } from 'vitest';
import { GET as smellsRoute } from '@/app/api/repos/[owner]/[repo]/code-smells/route';
import { GET as securityRoute } from '@/app/api/repos/[owner]/[repo]/security/route';
import { GET as review } from '@/app/api/repos/[owner]/[repo]/review/route';
import { GET as account } from '@/app/api/account/route';
import { GET as stats } from '@/app/api/dashboard/stats/route';
import { GET as history } from '@/app/api/scan/history/route';
import { at, bugs, create, findings, get, json, preview, runScan, scanId, setupFixtureRepo } from '../support/fix-pr';
import { ALICE, db, rows } from '../support/harness';

setupFixtureRepo();

/** Turns the saved scan into one from before the update: none of the new columns, tables or finding marks. */
async function makeOld() {
    await db.query('UPDATE repo_scans SET branch = NULL, commit_sha = NULL, mode = DEFAULT, source = DEFAULT');
    await db.query(`UPDATE scan_snapshots SET metrics = jsonb_set(metrics, '{findings}', (SELECT jsonb_object_agg(key, (SELECT COALESCE(jsonb_agg(one - 'trackId' - 'trigger' - 'needsContext'), '[]') FROM jsonb_array_elements(value) one)) FROM jsonb_each(metrics->'findings') WHERE jsonb_typeof(value) = 'array'))`);
    await db.query('DELETE FROM review_baselines');
    await db.query('DELETE FROM tracked_findings');
}

it('a customer from before the update keeps plan, old results and history, and gets the new features', async () => {
    await makeOld();
    // Bought before the 30-day rule, so there is no end date.
    expect(await json(account())).toMatchObject({ plan: 'pro', renewal: { kind: 'no_end' } });
    expect(await bugs()).toHaveLength(3);
    expect((await smellsRoute(get(), at('shop'))).status).toBe(200);
    expect((await securityRoute(get(), at('shop'))).status).toBe(200);
    expect((await stats()).status).toBe(200);
    const old = await json(history(new Request('http://localhost:3000/x')));
    expect(old.status).toBe(200);
    expect(JSON.stringify(old)).toContain(scanId);

    expect((await json(review(get(), at('shop')))).status).toBe(200);
    const next = await runScan();
    const { workspace } = await json(review(get(), at('shop')));
    expect(workspace.findings).toHaveLength(3);
    const { B } = await findings();
    const { preview: change } = await preview(next, B.id);
    expect(await create(next, B.id, change.id)).toMatchObject({ status: 200 });
    expect(await rows("SELECT github_pr_url FROM pull_request_suggestions WHERE status = 'published'")).toHaveLength(1);
    expect(await rows('SELECT plan_key, ends_at FROM subscriptions WHERE user_id = $1', [ALICE])).toEqual([{ plan_key: 'pro', ends_at: null }]);
});
