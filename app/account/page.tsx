"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import Layout from "@/app/components/Layout";
import PeriodView from "@/app/components/review/PeriodView";
import { Notice, SignIn, dayOf, link, muted, panel, primary, secondary, strong, when } from "@/app/components/review/ui";
import { PLAN_NAMES, PLAN_PERIOD_DAYS, formatPrice } from "@/app/lib/plans";
import type { Account } from "@/app/lib/review/account";

type GitHub = { connected: boolean; username: string | null };
type State = { status: "loading" | "signed-out" } | { status: "error"; message: string } | { status: "ready"; account: Account; github: GitHub | null };

function Renewal({ account }: { account: Account }) {
    const [hidden, setHidden] = useState(false);
    const { renewal } = account;
    if (renewal.kind === "no_end") return <p className={muted}>Your plan has no end date. There is nothing to renew.</p>;
    if (renewal.kind === "free") return <p className={muted}>You are on the Free plan. <Link href="/pricing" className={link}>See what Pro adds</Link></p>;
    if (renewal.kind === "running") return <p className={muted}>You have access until <strong className={strong}>{when(renewal.endsAt)}</strong>. It does not renew by itself. You can add {PLAN_PERIOD_DAYS} days from {dayOf(renewal.opens)}.</p>;
    const over = renewal.kind === "reactivate";
    const name = PLAN_NAMES[renewal.plan];
    return (
        <div className="space-y-3">
            <p className={strong}>{over ? <>Your {name} access ended on <strong>{when(renewal.endedAt)}</strong>. You are on the Free plan now. Your scans and pull requests are kept.</>
                : <>Your {name} access ends on <strong>{when(renewal.endsAt)}</strong>. Then you go back to Free. Your scans and pull requests are kept.</>}</p>
            {hidden ? <p role="status" className={muted}>Fine. Nothing is charged, and you can change your mind here at any time.</p> : (
                <>
                    <p className={muted}>{over ? `Pay ${formatPrice(renewal.plan)} today and you have access until about ${dayOf(renewal.until)}.`
                        : `Pay ${formatPrice(renewal.plan)} now and your access ends on ${dayOf(renewal.until)}. You keep the days you have left.`} One payment. No auto-renewal.</p>
                    <div className="flex flex-wrap gap-3">
                        <Link href={`/pricing?plan=${renewal.plan}&next=/account`} className={primary}>{over ? `Get ${name} again` : `Renew for ${PLAN_PERIOD_DAYS} days`}</Link>
                        <button onClick={() => setHidden(true)} className={secondary}>Not now</button>
                    </div>
                </>
            )}
        </div>
    );
}

export default function AccountPage() {
    const [state, setState] = useState<State>({ status: "loading" });
    const [asking, setAsking] = useState(false);
    const [problem, setProblem] = useState<string | null>(null);
    const load = useCallback(async () => {
        try {
            const [res, github] = await Promise.all([fetch("/api/account", { cache: "no-store" }), fetch("/api/account/github", { cache: "no-store" })]);
            const account = await res.json();
            if (res.status === 401) return setState({ status: "signed-out" });
            if (!res.ok) throw new Error(account.error);
            setState({ status: "ready", account, github: github.ok ? await github.json() : null });
        } catch (error) {
            setState({ status: "error", message: (error instanceof Error && error.message) || "Your account could not be loaded." });
        }
    }, []);
    useEffect(() => {
        const timer = setTimeout(() => void load(), 0);
        return () => clearTimeout(timer);
    }, [load]);
    const disconnect = async () => {
        const res = await fetch("/api/account/github", { method: "DELETE" }).catch(() => null);
        setProblem(res?.ok ? null : "GitHub was not disconnected. Please try again.");
        if (res?.ok) { setAsking(false); await load(); }
    };

    return (
        <Layout>
            <div className="max-w-4xl mx-auto px-4 py-8 space-y-8">
                <h1 className={`text-2xl font-bold ${strong}`}>Plan &amp; settings</h1>
                {state.status === "loading" && <p role="status" className={muted}>Loading...</p>}
                {state.status === "signed-out" && <SignIn next="/account">Sign in to see your plan and settings.</SignIn>}
                {state.status === "error" && <Notice tone="error" action={<button onClick={() => void load()} className={secondary}>Try again</button>}>{state.message}</Notice>}
                {state.status === "ready" && (
                    <>
                        <section aria-labelledby="plan" className={`${panel} p-4 sm:p-6 space-y-3`}>
                            <h2 id="plan" className={`text-lg font-bold ${strong}`}>{PLAN_NAMES[state.account.plan]} plan</h2>
                            <Renewal account={state.account} />
                            <p className={muted}><Link href="/pricing" className={link}>Compare plans</Link></p>
                        </section>

                        <section aria-labelledby="period" className="space-y-3">
                            <h2 id="period" className={`text-lg font-bold ${strong}`}>What you got since {dayOf(state.account.report.from)}</h2>
                            <PeriodView report={state.account.report} />
                        </section>

                        <section aria-labelledby="data" className={`${panel} p-4 sm:p-6 space-y-4`}>
                            <h2 id="data" className={`text-lg font-bold ${strong}`}>GitHub and your data</h2>
                            <DataUse />
                            {state.github?.connected ? (asking ? (
                                <div className="space-y-3">
                                    <p className={strong}>Disconnect GitHub? We delete the saved access key, and scans, pull requests and the Review Agent stop. Your saved reviews stay. You can connect again by signing in.</p>
                                    <div className="flex flex-wrap gap-3"><button onClick={disconnect} className={primary}>Yes, disconnect</button><button onClick={() => setAsking(false)} className={secondary}>Keep connected</button></div>
                                    {problem && <p role="alert" className="text-sm text-red-700 dark:text-red-300">{problem}</p>}
                                </div>
                            ) : (
                                <div className="flex flex-wrap items-center gap-3"><span className={strong}>Connected as {state.github.username}</span><button onClick={() => setAsking(true)} className={secondary}>Disconnect GitHub</button></div>
                            )) : state.github && (
                                <div className="flex flex-wrap items-center gap-3"><span className={strong}>GitHub is not connected.</span><a href="/api/auth/github/start?next=/account" className={secondary}>Connect GitHub</a></div>
                            )}
                        </section>

                        <section aria-labelledby="more" className="space-y-2">
                            <h2 id="more" className={`text-lg font-bold ${strong}`}>Other tools</h2>
                            <ul className="flex flex-wrap gap-x-6 gap-y-2 text-sm">
                                {[["/profile", "Your profile"], ["/dashboard", "Dashboard"], ["/history", "Scan history"], ["/#profile-review", "GitHub profile review"]].map(([href, name]) => <li key={href}><Link href={href} className={link}>{name}</Link></li>)}
                            </ul>
                        </section>
                    </>
                )}
            </div>
        </Layout>
    );
}

function DataUse() {
    return (
        <ul className={`${muted} list-disc pl-5 space-y-1`}>
            <li>GitHub gives us read and write access to all repositories you can reach. GitHub does not offer a smaller choice for this kind of sign-in.</li>
            <li>We write only when you press &quot;Create pull request&quot;. We never merge.</li>
            <li>A full scan sends the repository&apos;s name, its file names and its findings to an AI provider for a written summary, but no file contents. A README sends parts of your files. Preparing a fix sends up to 60 lines before and after the finding, with found passwords hidden.</li>
            <li>We save findings, file names, a fingerprint of each file, and the changes you prepare with the lines around them. We do not save whole files.</li>
            <li>The access key is saved encrypted. Our server can use it for the work you start.</li>
        </ul>
    );
}
