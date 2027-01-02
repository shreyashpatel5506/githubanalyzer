import { describe, expect, it } from 'vitest';
import { PlanLimitError, checkAndIncrementLimit, checkGuestLimit, runWithLimit } from '@/app/lib/billing';
import { ensureProfile } from '@/app/lib/profile-server';
import { createAdminClient } from '@/app/lib/supabase';
import { ALICE, rows, setupBackend } from '../support/harness';

setupBackend();
const usage = async (column: string) => (await rows(`SELECT ${column} AS n FROM usage_meters`))[0]?.n;

describe('usage limits', () => {
    it('blocks a paid feature for Free on the very first use', async () => {
        await expect(checkAndIncrementLimit(ALICE, 'free', 'bug_detection')).rejects.toBeInstanceOf(PlanLimitError);
        await expect(checkAndIncrementLimit(ALICE, 'free', 'pr_suggestion')).rejects.toBeInstanceOf(PlanLimitError);
    });

    it('parallel requests cannot pass the limit', async () => {
        const results = await Promise.allSettled(Array.from({ length: 5 }, () => checkAndIncrementLimit(ALICE, 'free', 'readme_generation')));
        expect(results.filter(({ status }) => status === 'fulfilled')).toHaveLength(3);
        expect(await usage('readme_generations')).toBe(3);
        expect(await rows('SELECT id FROM usage_meters')).toHaveLength(1);
    });

    it('starts again when the period is over', async () => {
        for (let i = 0; i < 3; i++) await checkAndIncrementLimit(ALICE, 'free', 'readme_generation');
        await expect(checkAndIncrementLimit(ALICE, 'free', 'readme_generation')).rejects.toThrow('limit');
        await rows("UPDATE usage_meters SET period_end = current_date - 1");
        await checkAndIncrementLimit(ALICE, 'free', 'readme_generation');
        expect(await usage('readme_generations')).toBe(1);
    });

    it('unlimited plans are counted and never blocked', async () => {
        for (let i = 0; i < 7; i++) await checkAndIncrementLimit(ALICE, 'pro_plus', 'readme_generation');
        expect(await usage('readme_generations')).toBe(7);
    });

    it('a failed task gives its use back', async () => {
        await expect(runWithLimit(ALICE, 'free', 'readme_generation', async () => { throw new Error('AI down'); })).rejects.toThrow('AI down');
        expect(await usage('readme_generations')).toBe(0);
    });

    it('a guest has one scan', async () => {
        await checkGuestLimit('guest-hash');
        await expect(checkGuestLimit('guest-hash')).rejects.toThrow('Guest limit');
    });
});

describe('profiles', () => {
    it('a new account whose email belongs to an old account still gets a profile', async () => {
        const id = '44444444-4444-4444-8444-444444444444';
        const profile = await ensureProfile({ userId: id, email: 'alice@example.test' }, createAdminClient());
        expect(profile).toMatchObject({ id, email: `${id}@placeholder.local`, subscription_plan: 'free' });
        expect(await rows('SELECT id FROM profiles WHERE email = $1', ['alice@example.test'])).toEqual([{ id: ALICE }]);
    });
});
