import type { SupabaseClient } from '@supabase/supabase-js';
import { createAdminClient } from './supabase';
import { isPlanKey, type PlanKey } from './plans';

const ACTIVE_STATUSES = ['active', 'trialing', 'past_due'];

function normalizePlan(raw: unknown): PlanKey {
    const plan = String(raw || 'free').toLowerCase();
    return isPlanKey(plan) ? plan : 'free';
}

export type Entitlement = { plan: PlanKey; endsAt: string | null };

/**
 * The subscriptions table is the source of truth. profiles.subscription_plan is
 * used only for accounts that never had a subscription row, so it can never
 * bring back a canceled or expired plan. Database errors throw: a paying user
 * must not silently become Free because a query failed.
 */
export async function getEntitlement(
    userId: string, supabase: SupabaseClient = createAdminClient()
): Promise<Entitlement> {
    if (!userId) return { plan: 'free', endsAt: null };

    const { data: subscriptions, error } = await supabase
        .from('subscriptions')
        .select('plan_key,status,ends_at')
        .eq('user_id', userId)
        .order('created_at', { ascending: false });
    if (error) throw new Error(`Subscription lookup failed: ${error.message}`);

    if (subscriptions.length > 0) {
        const active = subscriptions.find(({ status, ends_at }) =>
            ACTIVE_STATUSES.includes(status) && (!ends_at || new Date(ends_at).getTime() > Date.now()));
        return { plan: normalizePlan(active?.plan_key), endsAt: active?.ends_at ?? null };
    }

    const { data: profile, error: profileError } = await supabase
        .from('profiles').select('subscription_plan').eq('id', userId).maybeSingle();
    if (profileError) throw new Error(`Profile lookup failed: ${profileError.message}`);
    return { plan: normalizePlan(profile?.subscription_plan), endsAt: null };
}

export async function resolveUserPlan(
    userId: string, supabase: SupabaseClient = createAdminClient()
): Promise<PlanKey> {
    return (await getEntitlement(userId, supabase)).plan;
}

/** Paid plans are granted only by fulfill_payment(), never from here. */
export async function switchToFree(
    userId: string, supabase: SupabaseClient = createAdminClient()
): Promise<void> {
    const { error } = await supabase.rpc('switch_to_free', { p_user_id: userId });
    if (error) throw new Error(`Plan switch failed: ${error.message}`);
}
