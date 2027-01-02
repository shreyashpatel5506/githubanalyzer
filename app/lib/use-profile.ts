"use client";

import { useEffect, useSyncExternalStore } from "react";
import type { PlanKey } from "./plans";

export type LimitUsage = { used: number; limit: number };

export type ProfileData = {
    user: { username: string; email: string; avatar: string };
    plan: PlanKey;
    planEndsAt: string | null;
    limits: {
        repo_scan: LimitUsage;
        profile_scan: LimitUsage;
        readme_generation: LimitUsage;
        pull_requests: LimitUsage;
        eslint_analysis: LimitUsage;
        code_smell_scan: LimitUsage;
        bug_detection_usage: LimitUsage;
        security_scan_usage: LimitUsage;
        bug_detection: boolean;
        security_scan: boolean;
        pr_publish: boolean;
    };
    resetInHours: number;
};

type ProfileState = { status: "loading" | "ready" | "guest" | "error"; data: ProfileData | null };

/**
 * One shared copy of the profile, so every plan badge, limit and button on the
 * page changes together. Other tabs are told when the plan changes.
 */
const INITIAL: ProfileState = { status: "loading", data: null };
const FOCUS_REFRESH_MS = 30_000;
const listeners = new Set<() => void>();
let state = INITIAL;
let latestRequest = 0;
let lastRefresh = 0;
let channel: BroadcastChannel | null = null;

function setState(next: ProfileState) {
    state = next;
    listeners.forEach((listener) => listener());
}

/** Reads the profile from the server. On a failed read the last known data stays. */
export async function refreshProfile(): Promise<ProfileData | null> {
    const request = ++latestRequest;
    lastRefresh = Date.now();
    let next: ProfileState;
    try {
        const res = await fetch("/api/profile", { cache: "no-store" });
        if (res.status === 401) next = { status: "guest", data: null };
        else if (!res.ok) throw new Error(`Profile request failed (${res.status})`);
        else next = { status: "ready", data: await res.json() };
    } catch {
        next = { status: state.data ? "ready" : "error", data: state.data };
    }
    // A slower, older answer must not replace a newer one.
    if (request === latestRequest) setState(next);
    return next.data;
}

/** Call after the server confirmed a plan change. */
export async function planChanged(): Promise<ProfileData | null> {
    const data = await refreshProfile();
    channel?.postMessage("plan-changed");
    return data;
}

function onFocus() {
    if (Date.now() - lastRefresh > FOCUS_REFRESH_MS) void refreshProfile();
}

function subscribe(listener: () => void) {
    if (listeners.size === 0) {
        window.addEventListener("focus", onFocus);
        if ("BroadcastChannel" in window) {
            channel = new BroadcastChannel("claritycode-profile");
            channel.onmessage = () => void refreshProfile();
        }
    }
    listeners.add(listener);
    return () => {
        listeners.delete(listener);
        if (listeners.size > 0) return;
        window.removeEventListener("focus", onFocus);
        channel?.close();
        channel = null;
    };
}

/** Pass enabled=false until the user is known to be signed in. */
export function useProfile(enabled = true): ProfileState {
    const snapshot = useSyncExternalStore(subscribe, () => state, () => INITIAL);
    useEffect(() => {
        if (enabled && state.status === "loading" && lastRefresh === 0) void refreshProfile();
    }, [enabled]);
    return snapshot;
}
