/** Plan configuration. Safe to import from client components: no secrets, no server code. */

export const PLAN_LIMITS = {
    free: {
        repo_scan: 5,
        profile_scan: 1,
        readme_generation: 3,
        eslint_analysis: 5,
        bug_detection: false,
        security_scan: false,
        deep_code_smell_scan: 0,
        scan_history: false,
        pr_publish: false,
    },
    pro: {
        repo_scan: -1,
        profile_scan: 20,
        readme_generation: 20,
        eslint_analysis: 50,
        bug_detection: true,
        security_scan: true,
        deep_code_smell_scan: 10,
        scan_history: true,
        pr_publish: true,
    },
    pro_plus: {
        repo_scan: -1,
        profile_scan: -1,
        readme_generation: -1,
        eslint_analysis: -1,
        bug_detection: true,
        security_scan: true,
        deep_code_smell_scan: -1,
        scan_history: true,
        pr_publish: true,
    },
} as const;

export type PlanKey = keyof typeof PLAN_LIMITS;
export type PaidPlanKey = Exclude<PlanKey, 'free'>;

export const PLAN_PRICES: Record<PlanKey, number> = {
    free: 0,
    pro: 3.00,
    pro_plus: 6.00,
};

export const PLAN_NAMES: Record<PlanKey, string> = {
    free: 'Free',
    pro: 'Pro',
    pro_plus: 'Pro Plus',
};

/** One payment gives this many days. Nothing is charged automatically. */
export const PLAN_PERIOD_DAYS = 30;
/** The same plan can be bought again only near its end. The new days are added to the days left. */
export const RENEW_WINDOW_DAYS = 7;

const PLAN_RANK: Record<PlanKey, number> = { free: 0, pro: 1, pro_plus: 2 };

export function isPlanKey(value: unknown): value is PlanKey {
    return typeof value === 'string' && Object.hasOwn(PLAN_LIMITS, value);
}

export function isPaidPlan(value: unknown): value is PaidPlanKey {
    return isPlanKey(value) && value !== 'free';
}

export function planRank(plan: PlanKey): number {
    return PLAN_RANK[plan];
}

/** True when the plan can be bought now: it is higher, or it is the current plan and ends soon. */
export function canBuyPlan(current: { plan: PlanKey; endsAt: string | null }, plan: PaidPlanKey): boolean {
    if (planRank(plan) > planRank(current.plan)) return true;
    return plan === current.plan && !!current.endsAt
        && new Date(current.endsAt).getTime() - Date.now() <= RENEW_WINDOW_DAYS * 86_400_000;
}

export function formatPrice(plan: PlanKey): string {
    const price = PLAN_PRICES[plan];
    return Number.isInteger(price) ? `$${price}` : `$${price.toFixed(2)}`;
}
