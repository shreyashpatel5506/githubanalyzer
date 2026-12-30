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

export function formatPrice(plan: PlanKey): string {
    const price = PLAN_PRICES[plan];
    return Number.isInteger(price) ? `$${price}` : `$${price.toFixed(2)}`;
}
