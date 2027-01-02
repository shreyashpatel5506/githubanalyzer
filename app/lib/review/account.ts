import type { SupabaseClient } from '@supabase/supabase-js';
import { getEntitlement } from '../entitlements';
import { PLAN_PERIOD_DAYS, RENEW_WINDOW_DAYS, canBuyPlan, isPaidPlan, type PaidPlanKey, type PlanKey } from '../plans';
import { loadPeriod, type PeriodReport } from './period';

const DAY = 86_400_000;
export type Renewal =
    /** Paid time is running. `opens` is the first day the same plan can be bought again. */
    | { kind: 'running'; endsAt: string; opens: string }
    /** Buying now adds days to the end. */
    | { kind: 'renew'; plan: PaidPlanKey; endsAt: string; until: string }
    /** Paid time is over. Buying now starts today. */
    | { kind: 'reactivate'; plan: PaidPlanKey; endedAt: string; until: string }
    /** Earlier buyers, whose plan has no end. */
    | { kind: 'no_end' }
    | { kind: 'free' };
export type Account = { plan: PlanKey; renewal: Renewal; periodDays: number; lastPayment: string | null; report: PeriodReport };

export async function loadAccount(supabase: SupabaseClient, userId: string, now = Date.now()): Promise<Account> {
    const { plan, endsAt } = await getEntitlement(userId, supabase);
    const [{ data: ended, error }, { data: payment, error: paymentError }] = await Promise.all([
        supabase.from('subscriptions').select('plan_key, ends_at').eq('user_id', userId).eq('status', 'active')
            .not('ends_at', 'is', null).lte('ends_at', new Date(now).toISOString()).order('ends_at', { ascending: false }).limit(1).maybeSingle(),
        supabase.from('payments').select('captured_at').eq('user_id', userId).not('fulfilled_at', 'is', null).order('fulfilled_at', { ascending: false }).limit(1).maybeSingle(),
    ]);
    if (error || paymentError) throw new Error((error ?? paymentError)!.message);

    const after = (from: number) => new Date(from + PLAN_PERIOD_DAYS * DAY).toISOString();
    const renewal: Renewal = isPaidPlan(plan)
        ? !endsAt ? { kind: 'no_end' }
            : canBuyPlan({ plan, endsAt }, plan) ? { kind: 'renew', plan, endsAt, until: after(new Date(endsAt).getTime()) }
                : { kind: 'running', endsAt, opens: new Date(new Date(endsAt).getTime() - RENEW_WINDOW_DAYS * DAY).toISOString() }
        : ended && isPaidPlan(ended.plan_key) ? { kind: 'reactivate', plan: ended.plan_key, endedAt: ended.ends_at, until: after(now) } : { kind: 'free' };
    // The paid period for a paid plan, otherwise the last 30 days. Never more than 60 days.
    const from = Math.max(payment?.captured_at && renewal.kind !== 'free' ? new Date(payment.captured_at).getTime() : 0, now - (payment ? 60 : PLAN_PERIOD_DAYS) * DAY);
    return { plan, renewal, periodDays: PLAN_PERIOD_DAYS, lastPayment: payment?.captured_at ?? null, report: await loadPeriod(supabase, userId, plan, new Date(from).toISOString()) };
}
