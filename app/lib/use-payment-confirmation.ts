"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { planChanged } from "./use-profile";

export type PaymentPhase =
    | "idle" | "processing" | "verifying" | "activating"
    | "active" | "pending" | "activation_pending" | "failed" | "not_captured"
    | "already_active" | "refunded" | "review" | "signed_out" | "not_found";

const STORAGE_KEY = "claritycode-pending-order";
/** PayPal keeps an approved, uncaptured order for about three hours. */
const RESUME_WINDOW_MS = 3 * 60 * 60 * 1000;
const RETRY_DELAYS_MS = [1500, 3000, 5000, 8000, 12000];

const BUSY: PaymentPhase[] = ["processing", "verifying", "activating"];
export const isBusy = (phase: PaymentPhase) => BUSY.includes(phase);
/** Phases where paying again could charge the customer twice. */
export const blocksCheckout = (phase: PaymentPhase) =>
    isBusy(phase) || ["pending", "activation_pending", "review", "signed_out"].includes(phase);

export const PAYMENT_MESSAGES: Record<PaymentPhase, { tone: "success" | "warning" | "error" | "info"; text: string }> = {
    idle: { tone: "info", text: "" },
    processing: { tone: "info", text: "Processing your payment. Please keep this page open." },
    verifying: { tone: "info", text: "Verifying your payment with PayPal." },
    activating: { tone: "info", text: "Payment confirmed. Activating your plan." },
    active: { tone: "success", text: "Payment successful. Your plan is now active." },
    pending: { tone: "warning", text: "PayPal is still reviewing your payment. Your plan will activate automatically when it clears. Please do not pay again." },
    activation_pending: { tone: "warning", text: "We could not finish activating your plan yet. If you paid, your payment is safe and we will keep checking it. Please do not pay again." },
    failed: { tone: "error", text: "Your payment was declined and your plan was not changed. You can try another payment method." },
    not_captured: { tone: "warning", text: "The payment was not completed. You have not been charged." },
    already_active: { tone: "success", text: "This plan is already active on your account. You have not been charged again." },
    refunded: { tone: "warning", text: "This payment was refunded, so it does not include a paid plan." },
    review: { tone: "warning", text: "We received your payment but need to check it by hand. Please do not pay again. Contact support with your PayPal transaction ID." },
    signed_out: { tone: "warning", text: "Your session ended. Sign in again and we will finish activating your plan. Please do not pay again." },
    not_found: { tone: "error", text: "This payment does not belong to the account you are signed in to. Sign in with the account you paid from." },
};

const STATE_TO_PHASE: Record<string, PaymentPhase> = {
    active: "active", pending: "pending", failed: "failed", not_captured: "not_captured",
    already_active: "already_active", refunded: "refunded", review: "review",
    unauthenticated: "signed_out", not_found: "not_found", invalid: "not_captured",
};

function readPendingOrder(): string | null {
    try {
        const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || "null");
        if (typeof saved?.orderId === "string" && Date.now() - saved.at < RESUME_WINDOW_MS) return saved.orderId;
        localStorage.removeItem(STORAGE_KEY);
    } catch {
        // Storage can be blocked. The webhook still completes the payment.
    }
    return null;
}

function savePendingOrder(orderId: string | null) {
    try {
        if (orderId) localStorage.setItem(STORAGE_KEY, JSON.stringify({ orderId, at: Date.now() }));
        else localStorage.removeItem(STORAGE_KEY);
    } catch {
        // See readPendingOrder.
    }
}

/**
 * Confirms an approved PayPal order with our server. "active" is only reported
 * after the server says so. An unfinished order is picked up again after a
 * refresh, a closed tab or a new sign-in.
 */
export function usePaymentConfirmation(returnedOrderId: string | null) {
    const [phase, setPhase] = useState<PaymentPhase>("idle");
    const running = useRef(false);
    const mounted = useRef(true);

    const confirm = useCallback(async (orderId: string): Promise<PaymentPhase> => {
        if (running.current) return "processing";
        running.current = true;
        savePendingOrder(orderId);
        setPhase("processing");

        let result: PaymentPhase = "activation_pending";
        for (let attempt = 0; mounted.current; attempt++) {
            try {
                const res = await fetch("/api/payments/paypal/capture", {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({ orderId }),
                });
                const body = await res.json();
                result = STATE_TO_PHASE[body?.state] || "activation_pending";
            } catch {
                result = "activation_pending";
            }
            if (result !== "pending" && result !== "activation_pending") break;
            if (attempt >= RETRY_DELAYS_MS.length || !mounted.current) break;
            setPhase("verifying");
            await new Promise((resolve) => setTimeout(resolve, RETRY_DELAYS_MS[attempt]));
        }

        running.current = false;
        if (!mounted.current) return result;
        if (result === "active" || result === "already_active") {
            setPhase("activating");
            await planChanged();
        }
        // Keep the order for a later visit only while its outcome is still open.
        if (!["pending", "activation_pending", "signed_out"].includes(result)) savePendingOrder(null);
        setPhase(result);
        return result;
    }, []);

    useEffect(() => {
        mounted.current = true;
        const orderId = returnedOrderId || readPendingOrder();
        // Deferred so React's development double mount does not start it twice.
        const timer = orderId ? setTimeout(() => void confirm(orderId), 0) : undefined;
        return () => {
            mounted.current = false;
            clearTimeout(timer);
        };
    }, [returnedOrderId, confirm]);

    return { phase, confirm };
}
