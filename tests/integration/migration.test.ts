import { describe, expect, it } from 'vitest';
import { BASE_MIGRATION, PAYMENT_MIGRATION, PAYMENT_ROLLBACK, REVIEW_MIGRATION, REVIEW_ROLLBACK, applyMigration, createDatabase } from '../support/database';

const USER = '11111111-1111-4111-8111-111111111111';

describe('payment migration', () => {
    it('upgrades existing data, keeps every row and can run twice', async () => {
        const db = await createDatabase([BASE_MIGRATION]);
        await db.exec(`
            INSERT INTO profiles (id, email, subscription_plan) VALUES ('${USER}', 'a@example.test', 'pro');
            INSERT INTO subscriptions (user_id, plan_key, status, started_at, created_at) VALUES
              ('${USER}', 'free', 'active', now(), now() - interval '2 days'), ('${USER}', 'pro', 'active', now(), now());`);
        await applyMigration(db, PAYMENT_MIGRATION);
        await applyMigration(db, PAYMENT_MIGRATION);

        const { rows } = await db.query('SELECT plan_key, status FROM subscriptions ORDER BY created_at');
        expect(rows).toEqual([{ plan_key: 'free', status: 'canceled' }, { plan_key: 'pro', status: 'active' }]);
        await db.close();
    });

    it('users can read their own payments and cannot change plans, usage or payments', async () => {
        const db = await createDatabase();
        await db.exec(`
            INSERT INTO profiles (id, email) VALUES ('${USER}', 'a@example.test'), ('other', 'b@example.test');
            INSERT INTO payments (order_id, user_id, plan_key, expected_amount) VALUES ('O1', '${USER}', 'pro', 0.2), ('O2', 'other', 'pro', 0.2);
            SET request.jwt.claim.sub = '${USER}'; SET ROLE authenticated;`);
        expect((await db.query('SELECT order_id FROM payments')).rows).toEqual([{ order_id: 'O1' }]);
        for (const sql of [
            "UPDATE profiles SET subscription_plan = 'pro_plus'",
            `INSERT INTO subscriptions (user_id, plan_key, status) VALUES ('${USER}', 'pro_plus', 'active')`,
            'UPDATE usage_meters SET repo_scans = 0',
            "UPDATE payments SET status = 'completed'",
            "SELECT fulfill_payment('O1', 'C1', 0.2, 'USD', now(), NULL, 'x')",
            `SELECT apply_user_plan('${USER}', 'pro_plus', NULL, NULL, 'x', 'x')`,
            `SELECT switch_to_free('other')`,
        ]) {
            await expect(db.query(sql), sql).rejects.toThrow(/permission denied/);
        }
        await db.close();
    });

    it('rolls back without losing payments, and can be applied again', async () => {
        const db = await createDatabase();
        await db.exec(`
            INSERT INTO profiles (id, email) VALUES ('${USER}', 'a@example.test');
            INSERT INTO payments (order_id, user_id, plan_key, expected_amount) VALUES ('O1', '${USER}', 'pro', 0.2);`);
        await db.query("SELECT fulfill_payment('O1', 'C1', 0.2, 'USD', now(), NULL, 'test')");
        await applyMigration(db, PAYMENT_ROLLBACK);
        await expect(db.query(`SELECT switch_to_free('${USER}')`)).rejects.toThrow(/does not exist/);
        await applyMigration(db, PAYMENT_MIGRATION);
        const { rows } = await db.query('SELECT p.status, s.plan_key FROM payments p JOIN subscriptions s ON s.payment_id = p.id');
        expect(rows).toEqual([{ status: 'completed', plan_key: 'pro' }]);
        await db.close();
    });
});

describe('release review migration', () => {
    const SERVER_ONLY = ['review_baselines', 'tracked_findings', 'review_agents', 'agent_jobs', 'daily_counts'];

    it('keeps existing scans and findings, and can run twice', async () => {
        const db = await createDatabase([BASE_MIGRATION, PAYMENT_MIGRATION]);
        await db.exec(`
            INSERT INTO profiles (id, email) VALUES ('${USER}', 'a@example.test');
            INSERT INTO repositories (github_repo_id, owner_username, name, full_name) VALUES (1, 'fixture', 'shop', 'fixture/shop');
            INSERT INTO repo_scans (repo_id, requested_by_user_id, status) SELECT id, '${USER}', 'completed' FROM repositories;`);
        await applyMigration(db, REVIEW_MIGRATION);
        await applyMigration(db, REVIEW_MIGRATION);
        expect((await db.query('SELECT status FROM repo_scans')).rows).toEqual([{ status: 'completed' }]);
        expect((await db.query('SELECT 1 FROM review_baselines')).rows).toEqual([]);
        await db.close();
    });

    it.each(['anon', 'authenticated'])('%s cannot read or change the new tables, or call the new functions', async (role) => {
        const db = await createDatabase();
        await db.exec(`SET request.jwt.claim.sub = '${USER}'; SET ROLE ${role};`);
        for (const table of SERVER_ONLY) {
            await expect(db.query(`SELECT * FROM ${table}`), table).rejects.toThrow(/permission denied/);
            await expect(db.query(`DELETE FROM ${table}`), table).rejects.toThrow(/permission denied/);
        }
        for (const call of ["count_today('x')", 'pilot_metrics(now(), now())', `claim_agent_job('${USER}', 1, 1)`, `complete_review('${USER}', '${USER}', '${USER}', 'a', 'b', 'c', '[]', '[]')`]) {
            await expect(db.query(`SELECT ${call}`), call).rejects.toThrow(/permission denied/);
        }
        await db.close();
    });

    it('rolls back without losing what people saved, and can be applied again', async () => {
        const db = await createDatabase();
        await db.exec(`
            INSERT INTO profiles (id, email) VALUES ('${USER}', 'a@example.test');
            INSERT INTO daily_counts (day, name, count) VALUES (current_date, 'sample_finished', 2);`);
        await applyMigration(db, REVIEW_ROLLBACK);
        await expect(db.query('SELECT * FROM pilot_metrics(now(), now())')).rejects.toThrow(/does not exist/);
        expect((await db.query('SELECT count FROM daily_counts')).rows).toEqual([{ count: 2 }]);
        await applyMigration(db, REVIEW_MIGRATION);
        await db.query("SELECT count_today('sample_finished')");
        expect((await db.query('SELECT count FROM daily_counts')).rows).toEqual([{ count: 3 }]);
        await db.close();
    });
});
