"use client";

import React, { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { X, CreditCard, Check } from "lucide-react";
import { getScanLimits } from "@/app/lib/scanner/scanConfig";
import { PLAN_LIMITS, PLAN_NAMES, PLAN_PERIOD_DAYS, formatPrice, type PlanKey } from "@/app/lib/plans";
import { PAYMENT_MESSAGES, blocksCheckout, isBusy, type PaymentPhase } from "@/app/lib/use-payment-confirmation";
import { planChanged } from "@/app/lib/use-profile";

interface PaymentModalProps {
    onClose: () => void;
    planKey: PlanKey;
    /** The user already has this plan and adds more days to it. */
    renewing: boolean;
    currentPlan: PlanKey | null;
    /** End of the plan the user has now. */
    endsAt: string | null;
    /** Page to go on with after paying. */
    returnTo: string | null;
    /** State of the order being confirmed, owned by the page. */
    phase: PaymentPhase;
    onApproved: (orderId: string) => Promise<PaymentPhase>;
}

type PayPalButtons = { render: (element: HTMLElement) => Promise<void>; close?: () => Promise<void> };
type PayPalSdk = { Buttons: (options: Record<string, unknown>) => PayPalButtons };
type PayPalWindow = Window & { paypal?: PayPalSdk };

/** Before PayPal approval. After approval the page's payment phase takes over. */
type CheckoutStep = "loading" | "ready" | "creating" | "awaiting" | "unavailable";

const FEATURES: Record<PlanKey, string[]> = {
    free: [],
    pro: [
        "Unlimited repository scans",
        "Bug and security results",
        "Fix pull requests that you check first",
        "Full scan history",
        `${PLAN_LIMITS.pro.readme_generation} README generations a month`,
    ],
    pro_plus: [
        "Everything in Pro",
        `Up to ${getScanLimits("pro_plus").maxFiles} files per scan, instead of ${getScanLimits("pro").maxFiles}`,
        "Unlimited README generations",
    ],
};

let paypalScript: Promise<PayPalSdk> | null = null;
function loadPayPal(clientId: string): Promise<PayPalSdk> {
    const sdk = (window as PayPalWindow).paypal;
    if (sdk) return Promise.resolve(sdk);

    paypalScript ??= new Promise<PayPalSdk>((resolve, reject) => {
        const script = document.createElement("script");
        const fail = () => {
            // Allows another attempt after an ad blocker or network problem.
            paypalScript = null;
            script.remove();
            reject(new Error("PayPal could not be loaded"));
        };
        script.src = `https://www.paypal.com/sdk/js?client-id=${encodeURIComponent(clientId)}&currency=USD&intent=capture`;
        script.async = true;
        script.onload = () => {
            const loaded = (window as PayPalWindow).paypal;
            if (loaded) resolve(loaded);
            else fail();
        };
        script.onerror = fail;
        document.body.appendChild(script);
    });
    return paypalScript;
}

const TONE_CLASSES = {
    success: "bg-green-500/15 text-green-300",
    warning: "bg-yellow-500/15 text-yellow-200",
    error: "bg-red-500/15 text-red-300",
    info: "bg-white/10 text-gray-200",
};

export default function PaymentModal({ onClose, planKey, renewing, currentPlan, endsAt, returnTo, phase, onApproved }: PaymentModalProps) {
    const [step, setStep] = useState<CheckoutStep>("loading");
    const [loadAttempt, setLoadAttempt] = useState(0);
    const [notice, setNotice] = useState<{ tone: keyof typeof TONE_CLASSES; text: string } | null>(null);
    const [switching, setSwitching] = useState(false);
    const [switched, setSwitched] = useState(false);
    const buttonContainerRef = useRef<HTMLDivElement>(null);
    const onApprovedRef = useRef(onApproved);

    const isFree = planKey === "free";
    const busy = isBusy(phase) || switching || step === "creating";
    const finished = phase === "active" || phase === "already_active" || switched;

    useEffect(() => {
        onApprovedRef.current = onApproved;
    }, [onApproved]);

    useEffect(() => {
        if (isFree) return;
        let active = true;
        let buttons: PayPalButtons | null = null;

        const start = async () => {
            try {
                const res = await fetch("/api/payments/paypal/config");
                if (!res.ok) throw new Error("PayPal configuration is unavailable");
                const { clientId } = await res.json();
                const paypal = await loadPayPal(clientId);
                const container = buttonContainerRef.current;
                if (!active || !container) return;

                container.replaceChildren();
                buttons = paypal.Buttons({
                    style: { layout: "vertical", color: "gold", shape: "rect", label: "paypal" },
                    createOrder: async () => {
                        setNotice(null);
                        setStep("creating");
                        const orderRes = await fetch("/api/payments/paypal/create-order", {
                            method: "POST",
                            headers: { "Content-Type": "application/json" },
                            body: JSON.stringify({ planKey }),
                        });
                        const order = await orderRes.json().catch(() => ({}));
                        if (!orderRes.ok || !order.orderId) {
                            // Another tab may have completed the upgrade already.
                            if (orderRes.status === 409) void planChanged();
                            const text = order.error || "We could not start the payment. You have not been charged.";
                            setNotice({ tone: "error", text });
                            setStep("ready");
                            throw new Error(text);
                        }
                        setStep("awaiting");
                        return order.orderId;
                    },
                    onApprove: async ({ orderID }: { orderID: string }) => {
                        setStep("ready");
                        await onApprovedRef.current(orderID);
                    },
                    onCancel: () => {
                        setStep("ready");
                        setNotice({ tone: "warning", text: "Payment canceled. You have not been charged." });
                    },
                    onError: () => {
                        setStep("ready");
                        setNotice((current) => current ?? {
                            tone: "error", text: "PayPal could not complete the checkout. Please try again.",
                        });
                    },
                });
                await buttons.render(container);
                if (active) setStep("ready");
            } catch {
                if (active) setStep("unavailable");
            }
        };

        void start();
        return () => {
            active = false;
            void buttons?.close?.().catch(() => undefined);
        };
    }, [isFree, planKey, loadAttempt]);

    useEffect(() => {
        const onKeyDown = (event: KeyboardEvent) => {
            if (event.key === "Escape" && !busy) onClose();
        };
        document.addEventListener("keydown", onKeyDown);
        return () => document.removeEventListener("keydown", onKeyDown);
    }, [busy, onClose]);

    const switchToFree = async () => {
        setSwitching(true);
        setNotice(null);
        try {
            const res = await fetch("/api/create-checkout", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ planKey }),
            });
            const data = await res.json();
            if (!res.ok) throw new Error(data.error);
            await planChanged();
            setSwitched(true);
            setNotice({ tone: "success", text: data.message });
        } catch (error) {
            setNotice({ tone: "error", text: (error instanceof Error && error.message) || "Plan switch failed. Please try again." });
        } finally {
            setSwitching(false);
        }
    };

    const retryLoading = () => {
        setStep("loading");
        setLoadAttempt((attempt) => attempt + 1);
    };

    const message = phase !== "idle" ? PAYMENT_MESSAGES[phase]
        : step === "creating" ? { tone: "info" as const, text: "Creating your order." }
            : step === "awaiting" ? { tone: "info" as const, text: "Waiting for you to finish in the PayPal window." }
                : notice;
    const [opened] = useState(() => Date.now());
    const day = (time: number) => new Date(time).toLocaleDateString(undefined, { day: "numeric", month: "long", year: "numeric" });
    const renewsFrom = renewing && endsAt ? new Date(endsAt).getTime() : null;
    const until = day((renewsFrom ?? opened) + PLAN_PERIOD_DAYS * 86_400_000);
    const replaced = !renewing && !isFree && currentPlan && currentPlan !== "free" && endsAt;
    const hideButtons = blocksCheckout(phase) || finished;

    return (
        <div className="fixed inset-0 bg-black/60 backdrop-blur-sm z-50 overflow-y-auto" role="dialog" aria-modal="true" aria-labelledby="payment-title">
            <div className="flex min-h-full items-center justify-center p-4">
                <div className="bg-linear-to-br from-gray-900 to-purple-900 rounded-2xl p-6 sm:p-8 max-w-md w-full border border-white/20 shadow-2xl">
                    <div className="flex items-center justify-between mb-6">
                        <h2 id="payment-title" className="text-2xl font-bold text-white">
                            {isFree ? "Switch to Free" : `${renewing ? "Renew" : "Upgrade to"} ${PLAN_NAMES[planKey]}`}
                        </h2>
                        <button
                            onClick={onClose}
                            disabled={busy}
                            aria-label="Close"
                            className="text-gray-400 hover:text-white transition-colors disabled:opacity-40"
                        >
                            <X size={24} />
                        </button>
                    </div>

                    <div className="bg-white/10 rounded-lg p-6 mb-6">
                        <div className="flex items-center justify-between mb-4">
                            <span className="text-gray-300">Plan</span>
                            <span className="text-white font-semibold">{PLAN_NAMES[planKey]}</span>
                        </div>
                        <div className="border-t border-white/20 pt-4 flex items-center justify-between">
                            <span className="text-xl font-bold text-white">Total</span>
                            <span className="text-3xl font-bold text-purple-400">{formatPrice(planKey)}</span>
                        </div>
                    </div>

                    {isFree ? (
                        <p className="mb-6 text-sm text-gray-300">
                            You will lose access to paid features right away. Your scans and reports are kept.
                        </p>
                    ) : (
                        <div className="mb-6">
                            <h3 className="text-lg font-semibold text-white mb-3">What&apos;s Included:</h3>
                            <div className="space-y-2">
                                {FEATURES[planKey].map((feature) => (
                                    <div key={feature} className="flex items-center gap-2 text-gray-300">
                                        <Check size={16} className="text-green-400 shrink-0" />
                                        <span>{feature}</span>
                                    </div>
                                ))}
                            </div>
                        </div>
                    )}

                    {message && (
                        <p
                            role="status"
                            data-testid="payment-status"
                            className={`mb-4 rounded-lg px-4 py-3 text-sm text-center ${TONE_CLASSES[message.tone]}`}
                        >
                            {message.text}
                        </p>
                    )}

                    {finished && returnTo ? (
                        <Link href={returnTo} className="block w-full text-center bg-emerald-700 hover:bg-emerald-800 text-white py-4 rounded-lg font-semibold">Go back to where you were</Link>
                    ) : finished ? (
                        <button
                            onClick={onClose}
                            className="w-full bg-linear-to-r from-purple-500 to-pink-500 text-white py-4 rounded-lg font-semibold hover:shadow-lg hover:shadow-purple-500/50 transition-all"
                        >
                            Done
                        </button>
                    ) : isFree ? (
                        <button
                            onClick={switchToFree}
                            disabled={switching}
                            className="w-full bg-linear-to-r from-purple-500 to-pink-500 text-white py-4 rounded-lg font-semibold hover:shadow-lg hover:shadow-purple-500/50 disabled:opacity-50 transition-all flex items-center justify-center gap-2"
                        >
                            <CreditCard size={20} />
                            {switching ? "Processing..." : "Switch to Free"}
                        </button>
                    ) : step === "unavailable" ? (
                        <div className="text-center text-sm text-gray-300">
                            <p className="mb-3">Payment methods could not be loaded. Check your connection or ad blocker.</p>
                            <button onClick={retryLoading} className="px-4 py-2 rounded-lg bg-white/10 text-white font-semibold hover:bg-white/20 transition">
                                Try again
                            </button>
                        </div>
                    ) : (
                        <div className={hideButtons ? "hidden" : "w-full min-h-[150px] relative"}>
                            {(step === "loading" || step === "creating") && (
                                <div className="absolute inset-0 bg-gray-900/80 flex items-center justify-center text-sm text-gray-300 font-semibold rounded-lg z-10 p-4 text-center">
                                    {step === "loading" ? "Loading payment methods..." : "Creating your order..."}
                                </div>
                            )}
                            <div ref={buttonContainerRef} id="paypal-button-container" className="w-full" />
                        </div>
                    )}

                    {!isFree && !finished && (
                        <p className="text-xs text-gray-300 text-center mt-4">
                            {replaced && <span className="block mb-2 text-yellow-200">Your {PLAN_NAMES[currentPlan]} days until {day(new Date(endsAt).getTime())} are replaced, not added. To use them first, upgrade after that day.</span>}
                            One payment for {PLAN_PERIOD_DAYS} days{renewing ? ", added to the days you have left" : ", starting today"}. Your access ends on {until}. You will not be charged again automatically. Pay with PayPal or a debit or credit card.
                        </p>
                    )}
                </div>
            </div>
        </div>
    );
}
