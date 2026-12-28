import { createHash } from 'crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import { createAdminClient } from './supabase';
import { PLAN_LIMITS, isPlanKey } from './plans';

export { PLAN_LIMITS, PLAN_PRICES } from './plans';

type LimitKey = keyof (typeof PLAN_LIMITS)['free'];

const USAGE_COLUMNS = [
    'repo_scans', 'readme_generations', 'pr_creations', 'deep_scans',
    'eslint_analyses', 'code_smell_scans', 'bug_detections', 'security_scans',
] as const;
type UsageColumn = (typeof USAGE_COLUMNS)[number];
type UsageRow = Record<UsageColumn, number | null> & { id: string; period_end: string };

/** The plan does not allow this action. Maps to HTTP 403, which opens the upgrade dialog. */
export class PlanLimitError extends Error {
    status = 403;
}

/** HTTP status for an error thrown inside an API route. */
export function errorStatus(error: unknown): number {
    return error instanceof PlanLimitError ? error.status : 500;
}

export function hasFeatureAccess(plan: string, feature: string): boolean {
    const limits = PLAN_LIMITS[isPlanKey(plan) ? plan : 'free'];
    const value = limits[feature as LimitKey];
    return typeof value === 'number' ? value !== 0 : value === true;
}

const METRICS: Record<string, { column: UsageColumn; limitKey?: LimitKey; feature?: LimitKey }> = {
    repo_scans: { column: 'repo_scans', limitKey: 'repo_scan' },
    readme_generation: { column: 'readme_generations', limitKey: 'readme_generation' },
    eslint_analysis: { column: 'eslint_analyses', limitKey: 'eslint_analysis' },
    deep_code_smell_scan: { column: 'code_smell_scans', limitKey: 'deep_code_smell_scan' },
    bug_detection: { column: 'bug_detections', limitKey: 'deep_code_smell_scan', feature: 'bug_detection' },
    security_scan: { column: 'security_scans', limitKey: 'deep_code_smell_scan', feature: 'security_scan' },
    pr_suggestion: { column: 'pr_creations', feature: 'pr_publish' },
};
export type FeatureMetric = keyof typeof METRICS;

/** Usage periods are calendar months in UTC, as the profile page tells users. */
export function currentPeriod(now = new Date()): { period_start: string; period_end: string } {
    const day = (monthOffset: number) =>
        new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + monthOffset, 1)).toISOString().slice(0, 10);
    return { period_start: day(0), period_end: day(1) };
}

function emptyUsage(): Record<UsageColumn, number> {
    return Object.fromEntries(USAGE_COLUMNS.map((column) => [column, 0])) as Record<UsageColumn, number>;
}

/** The same owner always gets the same ID, so parallel first requests cannot create two rows. */
function usageRowId(owner: string): string {
    const hex = createHash('sha256').update(`usage:${owner}`).digest('hex');
    return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20, 32)].join('-');
}

/**
 * Current usage row for a user or guest. Creates it when missing and resets the
 * counters once the stored period is over.
 */
export async function getUsage(
    supabase: SupabaseClient, owner: { user_id: string } | { guest_id: string }
): Promise<UsageRow> {
    const [column, value] = Object.entries(owner)[0];
    const read = async () => {
        const { data, error } = await supabase
            .from('usage_meters').select('*').eq(column, value)
            .order('created_at', { ascending: true }).order('id').limit(1).maybeSingle();
        if (error) throw new Error(`Usage lookup failed: ${error.message}`);
        return data as UsageRow | null;
    };

    const usage = await read();
    const today = new Date().toISOString().slice(0, 10);
    if (usage && usage.period_end > today) return usage;

    if (usage) {
        // Matching on the old period_end lets only one parallel request reset it.
        const { error } = await supabase
            .from('usage_meters').update({ ...emptyUsage(), ...currentPeriod() })
            .eq('id', usage.id).eq('period_end', usage.period_end);
        if (error) throw new Error(`Usage reset failed: ${error.message}`);
    } else {
        const { error } = await supabase
            .from('usage_meters').insert({ id: usageRowId(value), ...owner, ...emptyUsage(), ...currentPeriod() });
        if (error && error.code !== '23505') throw new Error(`Usage creation failed: ${error.message}`);
    }

    const fresh = await read();
    if (!fresh) throw new Error('Usage creation failed');
    return fresh;
}

/**
 * Adds one to a counter if it is below the limit (-1 means unlimited). The
 * update matches the value that was read, so parallel requests cannot pass the
 * limit together. Returns false when the limit is reached.
 */
async function consume(
    supabase: SupabaseClient, owner: { user_id: string } | { guest_id: string }, column: UsageColumn, limit: number
): Promise<boolean> {
    for (let attempt = 0; attempt < 8; attempt++) {
        const usage = await getUsage(supabase, owner);
        const used = usage[column];
        if (limit !== -1 && (used ?? 0) >= limit) return false;

        const update = supabase.from('usage_meters').update({ [column]: (used ?? 0) + 1 }).eq('id', usage.id);
        const { data, error } = await (used === null ? update.is(column, null) : update.eq(column, used)).select('id');
        if (error) throw new Error(`Usage update failed: ${error.message}`);
        if (data.length > 0) return true;
    }
    throw new Error('Usage is being updated by another request. Please try again.');
}

/** Checks plan access and the monthly limit, then counts the use. */
export async function checkAndIncrementLimit(
    userId: string, plan: string, feature: FeatureMetric, supabase: SupabaseClient = createAdminClient()
): Promise<void> {
    const metric = METRICS[feature];
    if (!metric) throw new Error(`Unknown usage metric: ${feature}`);
    const limits = PLAN_LIMITS[isPlanKey(plan) ? plan : 'free'];

    const limit = metric.limitKey ? Number(limits[metric.limitKey]) : -1;
    if ((metric.feature && !limits[metric.feature]) || limit === 0) {
        throw new PlanLimitError('This feature is not available on your current plan. Please upgrade.');
    }
    if (!await consume(supabase, { user_id: userId }, metric.column, limit)) {
        throw new PlanLimitError('Monthly usage limit reached for your current plan. Please upgrade for higher limits.');
    }
}

const GUEST_REPO_SCANS = 1;

/** Guests are identified by a hash of their address and browser. */
export async function checkGuestLimit(guestId: string, supabase: SupabaseClient = createAdminClient()): Promise<void> {
    if (!await consume(supabase, { guest_id: guestId }, 'repo_scans', GUEST_REPO_SCANS)) {
        throw new PlanLimitError('Guest limit reached. Please sign in to continue.');
    }
}

/** Counts one use, runs the task, and gives the use back if the task fails. */
export async function runWithLimit<T>(
    userId: string, plan: string, feature: FeatureMetric, task: () => Promise<T>,
    supabase: SupabaseClient = createAdminClient()
): Promise<T> {
    await checkAndIncrementLimit(userId, plan, feature, supabase);
    try {
        return await task();
    } catch (error) {
        await giveBack(supabase, userId, METRICS[feature].column).catch((cause) =>
            console.error('[USAGE] Could not give back a failed use:', cause));
        throw error;
    }
}

/** Takes one use off a counter, never below zero. */
export async function giveBack(supabase: SupabaseClient, userId: string, column: UsageColumn): Promise<void> {
    for (let attempt = 0; attempt < 8; attempt++) {
        const usage = await getUsage(supabase, { user_id: userId });
        const used = usage[column] ?? 0;
        if (used <= 0) return;
        const { data, error } = await supabase.from('usage_meters')
            .update({ [column]: used - 1 }).eq('id', usage.id).eq(column, used).select('id');
        if (error) throw new Error(error.message);
        if (data.length > 0) return;
    }
}

const GUEST_PROFILE_REVIEWS = 60;
const USER_PROFILE_REVIEWS = 300;

/**
 * Stops one visitor from using up the shared AI quota. The limits are far above
 * normal use. When the counter cannot be reached, the review still works.
 */
export async function allowProfileReview(visitor: string, signedIn: boolean, supabase?: SupabaseClient): Promise<boolean> {
    try {
        const guest_id = `profile-review:${createHash('sha256').update(visitor).digest('hex')}`;
        return await consume(supabase ?? createAdminClient(), { guest_id }, 'deep_scans', signedIn ? USER_PROFILE_REVIEWS : GUEST_PROFILE_REVIEWS);
    } catch (error) {
        console.error('[USAGE] Profile review could not be counted:', error);
        return true;
    }
}
