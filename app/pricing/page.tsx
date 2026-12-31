"use client";

import React, { Suspense, useCallback, useState } from "react";
import { useSearchParams } from "next/navigation";
import Layout from "../components/Layout";
import PaymentModal from "../components/PaymentModal";
import { Card, CardContent } from "../components/Card";
import { CheckCircle2, Crown, ShieldCheck, Sparkles, Zap } from "lucide-react";
import { PLAN_NAMES, PLAN_PERIOD_DAYS, PLAN_PRICES, canBuyPlan, formatPrice, planRank, type PlanKey } from "@/app/lib/plans";
import { PAYMENT_MESSAGES, blocksCheckout, usePaymentConfirmation } from "@/app/lib/use-payment-confirmation";
import { useProfile } from "@/app/lib/use-profile";

const plans = [
    {
        key: "free",
        subtitle: "Start exploring repository intelligence",
        features: ["5 repo scans", "1 profile scan", "3 README generations", "Basic dashboard insights"],
    },
    {
        key: "pro",
        subtitle: "Best for active solo builders",
        features: ["Unlimited repo scans", "20 profile scans", "Bug + security detection", "Advanced AI recommendations"],
    },
    {
        key: "pro_plus",
        subtitle: "For teams and power users",
        features: ["Everything unlimited", "Largest repository scans", "Auto PR publishing", "Premium support"],
    },
] as const;

function planIcon(planKey: string) {
    if (planKey === "pro_plus") return <Crown className="w-5 h-5" />;
    if (planKey === "pro") return <Zap className="w-5 h-5" />;
    return <ShieldCheck className="w-5 h-5" />;
}

/** Messages for the plain redirects back from PayPal and older links. */
const RETURN_MESSAGES: Record<string, { tone: "warning" | "error"; text: string }> = {
    cancelled: { tone: "warning", text: "Payment was cancelled. No changes were made." },
    missing_token: { tone: "error", text: "PayPal did not return a payment. If you were charged, please contact support before paying again." },
    failed: { tone: "error", text: "The payment was not completed. If you were charged, please contact support before paying again." },
};

const BANNER_CLASSES = {
    success: "bg-green-500/10 text-green-600 dark:text-green-300",
    warning: "bg-yellow-500/10 text-yellow-700 dark:text-yellow-300",
    error: "bg-red-500/10 text-red-600 dark:text-red-300",
    info: "bg-blue-500/10 text-blue-600 dark:text-blue-300",
};

function PricingPageContent() {
    const [selectedPlan, setSelectedPlan] = useState<PlanKey | null>(null);
    const searchParams = useSearchParams();
    const { status, data: profile } = useProfile();
    const { phase, confirm } = usePaymentConfirmation(searchParams.get("order"));
    const currentPlan = profile?.plan ?? null;
    const isGuest = status === "guest";

    // The URL never proves a payment: success is shown only after the server confirms it.
    const paymentBanner = phase !== "idle"
        ? PAYMENT_MESSAGES[phase]
        : RETURN_MESSAGES[searchParams.get("payment") || ""] ?? null;

    const closeModal = useCallback(() => setSelectedPlan(null), []);

    return (
        <div className="max-w-7xl mx-auto px-4 py-10 space-y-10 animate-in fade-in slide-in-from-bottom-4 duration-500">
            <div className="text-center max-w-3xl mx-auto">
                <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full text-xs font-black tracking-wider uppercase bg-emerald-500/10 text-emerald-500 border border-emerald-500/20 mb-4">
                    <Sparkles className="w-4 h-4" />
                    Pricing
                </div>
                <h1 className="text-4xl md:text-5xl font-black text-gray-900 dark:text-white tracking-tight">
                    Pick the plan that matches your coding velocity
                </h1>
                <p className="text-gray-500 dark:text-gray-400 mt-4 text-lg">
                    Same clean workflow. More depth, automation, and insights as you scale.
                </p>

                <p className="text-sm text-gray-500 dark:text-gray-400 mt-2">
                    Each payment gives {PLAN_PERIOD_DAYS} days of access. We never charge you automatically.
                </p>

                {paymentBanner && (
                    <div
                        role="status"
                        className={`mt-6 inline-flex rounded-lg px-4 py-2 text-sm font-medium ${BANNER_CLASSES[paymentBanner.tone]}`}
                    >
                        {paymentBanner.text}
                    </div>
                )}
                {phase === "signed_out" && (
                    <a href="/api/auth/github/start?next=/pricing" className="block mt-3 text-sm font-bold text-emerald-600 dark:text-emerald-400 underline">
                        Sign in with GitHub
                    </a>
                )}
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
                {plans.map((plan) => {
                    const isPopular = plan.key === "pro";
                    const isCurrentPlan = currentPlan === plan.key;
                    const isIncluded = !!currentPlan && plan.key !== "free" && planRank(plan.key) < planRank(currentPlan);
                    const canRenew = isCurrentPlan && plan.key !== "free"
                        && canBuyPlan({ plan: currentPlan, endsAt: profile?.planEndsAt ?? null }, plan.key);
                    const isDisabled = status === "loading" || (isCurrentPlan && !canRenew) || isIncluded || blocksCheckout(phase);
                    const buttonClass = `block text-center w-full rounded-lg px-4 py-2.5 text-sm font-bold transition ${isDisabled
                        ? "bg-gray-200 text-gray-500 dark:bg-gray-700 dark:text-gray-300 cursor-not-allowed"
                        : "bg-emerald-600 hover:bg-emerald-700 text-white shadow-lg shadow-emerald-600/20"
                        }`;

                    return (
                        <Card
                            key={plan.key}
                            className={`relative overflow-hidden border-none shadow-lg dark:bg-gray-800/50 backdrop-blur-sm ${isPopular ? "ring-2 ring-emerald-500/40" : ""
                                }`}
                        >
                            {isPopular && (
                                <div className="absolute top-0 right-0 m-4 px-2.5 py-1 rounded-full text-[10px] font-black uppercase tracking-wider bg-emerald-500 text-white">
                                    Most Popular
                                </div>
                            )}
                            <CardContent className="pt-8 pb-6 space-y-5">
                                <div className="flex items-center gap-2 text-gray-900 dark:text-white">
                                    {planIcon(plan.key)}
                                    <h2 className="text-2xl font-black">{PLAN_NAMES[plan.key]}</h2>
                                </div>

                                <p className="text-sm text-gray-500 dark:text-gray-400">{plan.subtitle}</p>

                                <div className="flex items-end gap-1">
                                    <span className="text-4xl font-black text-gray-900 dark:text-white">{formatPrice(plan.key)}</span>
                                    <span className="text-gray-500 dark:text-gray-400 mb-1">{PLAN_PRICES[plan.key] > 0 ? `/ ${PLAN_PERIOD_DAYS} days` : "forever"}</span>
                                </div>

                                <div className="space-y-2">
                                    {plan.features.map((feature) => (
                                        <div key={feature} className="flex items-start gap-2 text-sm text-gray-700 dark:text-gray-300">
                                            <CheckCircle2 className="w-4 h-4 text-emerald-500 mt-0.5 shrink-0" />
                                            <span>{feature}</span>
                                        </div>
                                    ))}
                                </div>

                                {isGuest ? (
                                    <a href={`/api/auth/github/start?next=${plan.key === "free" ? "/repos" : "/pricing"}`} className={buttonClass}>
                                        {plan.key === "free" ? "Start for Free" : `Sign in to choose ${PLAN_NAMES[plan.key]}`}
                                    </a>
                                ) : (
                                    <button onClick={() => setSelectedPlan(plan.key)} disabled={isDisabled} className={buttonClass}>
                                        {canRenew ? `Renew ${PLAN_NAMES[plan.key]}`
                                            : isCurrentPlan ? "Current Plan"
                                            : isIncluded ? `Included in ${PLAN_NAMES[currentPlan]}`
                                                : plan.key === "free" ? "Switch to Free" : `Choose ${PLAN_NAMES[plan.key]}`}
                                    </button>
                                )}
                            </CardContent>
                        </Card>
                    );
                })}
            </div>

            {selectedPlan && (
                <PaymentModal onClose={closeModal} planKey={selectedPlan} renewing={selectedPlan === currentPlan} phase={phase} onApproved={confirm} />
            )}
        </div>
    );
}

export default function PricingPage() {
    return (
        <Layout>
            <Suspense fallback={<div className="min-h-screen" />}>
                <PricingPageContent />
            </Suspense>
        </Layout>
    );
}
