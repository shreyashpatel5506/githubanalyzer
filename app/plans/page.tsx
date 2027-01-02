import React from 'react';
import Link from 'next/link';
import Layout from '@/app/components/Layout';
import { PLAN_LIMITS, PLAN_NAMES, PLAN_PERIOD_DAYS, PLAN_PRICES, formatPrice, type PlanKey } from '@/app/lib/plans';
import { getScanLimits } from '@/app/lib/scanner/scanConfig';
import { Check, X, Infinity, Shield, Zap, Github } from 'lucide-react';

/** Only what people can use in the app, with the limits and prices the server enforces. */
const plans = (Object.keys(PLAN_LIMITS) as PlanKey[]).map((key) => ({ key, limits: PLAN_LIMITS[key], scan: getScanLimits(key) }));
type Plan = (typeof plans)[number];

const ROWS: Array<[string, (plan: Plan) => number | boolean | string]> = [
    ['Repository scans a month', ({ limits }) => limits.repo_scan],
    ['Files per scan, at most', ({ scan }) => scan.maxFiles],
    ['Largest file that is scanned', ({ scan }) => `${scan.maxFileSize / 1024} KB`],
    ['Code smell results', () => true],
    ['Bug results', ({ limits }) => limits.bug_detection],
    ['Security results', ({ limits }) => limits.security_scan],
    ['Fix pull requests, checked by you', ({ limits }) => limits.pr_publish],
    ['README generations a month', ({ limits }) => limits.readme_generation],
    ['Full scan history', ({ limits }) => limits.scan_history],
];

const formatValue = (value: number | boolean | string) => {
    if (typeof value === 'boolean') {
        return value ? <Check aria-label="Included" className="mx-auto h-5 w-5 text-green-500" /> : <X aria-label="Not included" className="mx-auto h-5 w-5 text-zinc-300" />;
    }
    if (value === -1) {
        return <Infinity aria-label="Unlimited" className="mx-auto h-5 w-5 text-blue-500" />;
    }
    return <span className="font-medium text-zinc-900 dark:text-zinc-100">{value}</span>;
};

export default function PlansPage() {
    return (
        <Layout>
        <div className="min-h-screen bg-zinc-50 py-16 px-4 dark:bg-black sm:px-6 lg:px-8">
            <div className="mx-auto max-w-7xl">
                <div className="text-center">
                    <h1 className="text-3xl font-bold tracking-tight text-zinc-900 dark:text-zinc-100 sm:text-4xl">
                        Simple, transparent pricing
                    </h1>
                    <p className="mt-4 text-lg text-zinc-600 dark:text-zinc-400">
                        Choose the plan that fits your needs. Upgrade at any time.
                    </p>
                </div>

                {/* Plans Grid */}
                <div className="mt-16 grid grid-cols-1 gap-8 md:grid-cols-3 md:items-center">
                    {plans.map((plan) => {
                        const isPro = plan.key === 'pro';
                        return (
                            <div
                                key={plan.key}
                                className={`relative flex flex-col rounded-2xl border bg-white p-8 shadow-sm dark:bg-zinc-900 ${isPro ? 'border-emerald-600' : 'border-zinc-200 dark:border-zinc-800'}`}
                            >
                                {plan.key === 'pro' && (
                                    <div className="absolute -top-5 left-0 right-0 mx-auto w-32 rounded-full bg-emerald-600 px-3 py-1 text-center text-sm font-medium text-white shadow-md">
                                        Recommended
                                    </div>
                                )}
                                <h3 className="text-xl font-semibold capitalize text-zinc-900 dark:text-zinc-100">
                                    {PLAN_NAMES[plan.key]}
                                </h3>
                                <div className="my-4 flex items-baseline">
                                    <span className="text-4xl font-bold tracking-tight text-zinc-900 dark:text-zinc-100">
                                        {formatPrice(plan.key)}
                                    </span>
                                    {PLAN_PRICES[plan.key] > 0 && (
                                        <span className="ml-1 text-lg font-normal text-zinc-500">/ {PLAN_PERIOD_DAYS} days</span>
                                    )}
                                </div>
                                <ul className="mb-8 space-y-4 flex-1">
                                    {/* Highlight Top Features */}
                                    <li className="flex items-center gap-3">
                                        <Github className="h-5 w-5 shrink-0 text-zinc-500" />
                                        <span className="text-sm text-zinc-600 dark:text-zinc-300">
                                            {plan.limits.repo_scan === -1 ? 'Unlimited' : plan.limits.repo_scan} Repo Scans
                                        </span>
                                    </li>
                                    <li className="flex items-center gap-3">
                                        <Shield className="h-5 w-5 shrink-0 text-zinc-500" />
                                        <span className="text-sm text-zinc-600 dark:text-zinc-300">
                                            {plan.limits.security_scan ? 'Bug and security results' : 'Code smell results only'}
                                        </span>
                                    </li>
                                    <li className="flex items-center gap-3">
                                        <Zap className="h-5 w-5 shrink-0 text-zinc-500" />
                                        <span className="text-sm text-zinc-600 dark:text-zinc-300">
                                            {plan.limits.pr_publish ? 'Fix pull requests' : 'No fix pull requests'}
                                        </span>
                                    </li>
                                </ul>
                                <Link
                                    href="/pricing"
                                    className={`w-full rounded-lg px-4 py-2.5 text-center text-sm font-semibold shadow-sm transition-colors ${isPro
                                            ? 'bg-emerald-700 text-white hover:bg-emerald-800'
                                            : 'bg-zinc-900 text-white hover:bg-zinc-800 dark:bg-white dark:text-black dark:hover:bg-zinc-200'
                                        }`}
                                >
                                    Get Started
                                </Link>
                            </div>
                        );
                    })}
                </div>

                {/* Comparison Table */}
                <div className="mt-24">
                    <h2 className="mb-10 text-2xl font-bold text-center text-zinc-900 dark:text-zinc-100">
                        Compare Features
                    </h2>
                    <div className="overflow-x-auto rounded-xl border border-zinc-200 bg-white shadow-sm dark:border-zinc-800 dark:bg-zinc-900">
                        <table className="w-full min-w-200 border-collapse text-left text-sm">
                            <thead>
                                <tr>
                                    <th className="p-4 font-medium text-zinc-900 dark:text-zinc-100 border-b border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-800/50">Feature</th>
                                    {plans.map((plan) => (
                                        <th key={plan.key} className="p-4 font-medium text-center text-zinc-900 dark:text-zinc-100 border-b border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-800/50 capitalize">
                                            {PLAN_NAMES[plan.key]}
                                        </th>
                                    ))}
                                </tr>
                            </thead>
                            <tbody className="divide-y divide-zinc-200 dark:divide-zinc-800">
                                {ROWS.map(([label, valueOf]) => (
                                    <tr key={label} className="hover:bg-zinc-50 dark:hover:bg-zinc-800/50 transition-colors">
                                        <td className="p-4 font-medium text-zinc-700 dark:text-zinc-300">{label}</td>
                                        {plans.map((plan) => (
                                            <td key={plan.key} className="p-4 text-center">{formatValue(valueOf(plan))}</td>
                                        ))}
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                </div>
            </div>
        </div>
        </Layout>
    );
}