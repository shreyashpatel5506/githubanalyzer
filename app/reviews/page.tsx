"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import Layout from "@/app/components/Layout";
import PeriodView from "@/app/components/review/PeriodView";
import { Notice, SignIn, count, link, muted, panel, secondary, strong, when } from "@/app/components/review/ui";
import type { PeriodReport } from "@/app/lib/review/period";

type State = { status: "loading" | "signed-out" } | { status: "error"; message: string } | { status: "ready"; report: PeriodReport };

export default function ReviewsPage() {
    const [days, setDays] = useState<7 | 30>(7);
    const [state, setState] = useState<State>({ status: "loading" });
    const load = useCallback(async () => {
        try {
            const res = await fetch(`/api/reviews?days=${days}`, { cache: "no-store" });
            const data = await res.json();
            if (res.status === 401) return setState({ status: "signed-out" });
            if (!res.ok) throw new Error(data.error);
            setState({ status: "ready", report: data.report });
        } catch (error) {
            setState({ status: "error", message: (error instanceof Error && error.message) || "The reviews could not be loaded." });
        }
    }, [days]);
    useEffect(() => {
        const timer = setTimeout(() => void load(), 0);
        return () => clearTimeout(timer);
    }, [load]);

    return (
        <Layout>
            <div className="max-w-4xl mx-auto px-4 py-8 space-y-6">
                <div className="flex flex-wrap items-end justify-between gap-4">
                    <div><h1 className={`text-2xl font-bold ${strong}`}>Reviews</h1><p className={muted}>What changed in this period, from your saved reviews.</p></div>
                    <div role="group" aria-label="Period" className="flex gap-2">
                        {([7, 30] as const).map((number) => <button key={number} aria-pressed={days === number} onClick={() => setDays(number)} className={`${secondary} ${days === number ? "ring-2 ring-emerald-600" : ""}`}>Last {number} days</button>)}
                    </div>
                </div>
                {state.status === "loading" && <p role="status" className={muted}>Loading...</p>}
                {state.status === "signed-out" && <SignIn next="/reviews">Sign in to see your reviews.</SignIn>}
                {state.status === "error" && <Notice tone="error" action={<button onClick={() => void load()} className={secondary}>Try again</button>}>{state.message}</Notice>}
                {state.status === "ready" && (
                    <>
                        <PeriodView report={state.report} />
                        {state.report.repositories.length > 0 && (
                            <section aria-labelledby="by-repo" className="space-y-3">
                                <h2 id="by-repo" className={`text-lg font-bold ${strong}`}>By repository</h2>
                                <ul className={`${panel} divide-y divide-gray-200 dark:divide-gray-700`}>
                                    {state.report.repositories.map((repo) => (
                                        <li key={repo.href} className="px-4 py-3 flex flex-wrap justify-between gap-2">
                                            <Link href={repo.href} className={`${link} break-all`}>{repo.fullName}</Link>
                                            <span className={muted}>{count(repo.revisions, "revision")}, {repo.open} open, last reviewed {when(repo.lastReview)}</span>
                                        </li>
                                    ))}
                                </ul>
                            </section>
                        )}
                        <p className={muted}><Link href="/history" className={link}>All scans</Link></p>
                    </>
                )}
            </div>
        </Layout>
    );
}
