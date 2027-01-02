"use client";

import { Suspense, useCallback, useEffect, useState } from "react";
import { useParams, useSearchParams } from "next/navigation";
import Link from "next/link";
import Layout from "@/app/components/Layout";
import { Notice, RepoHeader, SignIn, link, muted, panel, primary, secondary, shortSha, strong, when } from "@/app/components/review/ui";
import type { ReleaseSummary } from "@/app/lib/review/summary";

type State = { status: "loading" | "signed-out" } | { status: "error"; message: string } | { status: "ready"; summary: ReleaseSummary | null };

function Summary() {
    const { owner, repo } = useParams<{ owner: string; repo: string }>();
    const branch = useSearchParams().get("branch");
    const [state, setState] = useState<State>({ status: "loading" });
    const [withFiles, setWithFiles] = useState(false);
    const [text, setText] = useState("");
    const [edited, setEdited] = useState(false);
    const [copied, setCopied] = useState<"yes" | "failed" | null>(null);

    const load = useCallback(async (from?: string) => {
        try {
            const params = new URLSearchParams({ ...(branch && { branch }), ...(from && { from }) });
            const res = await fetch(`/api/repos/${owner}/${repo}/review/summary?${params}`, { cache: "no-store" });
            const data = await res.json();
            if (res.status === 401) return setState({ status: "signed-out" });
            if (!res.ok) throw new Error(data.error);
            setState({ status: "ready", summary: data.summary });
            setText(data.summary?.text ?? "");
            setWithFiles(false);
            setEdited(false);
        } catch (error) {
            setState({ status: "error", message: (error instanceof Error && error.message) || "The summary could not be loaded." });
        }
    }, [owner, repo, branch]);
    useEffect(() => {
        const timer = setTimeout(() => void load(), 0);
        return () => clearTimeout(timer);
    }, [load]);

    if (state.status === "signed-out") return <SignIn next={`/repos/${owner}/${repo}/review/summary`}>Sign in to write a client summary.</SignIn>;
    const summary = state.status === "ready" ? state.summary : null;
    const copy = async () => {
        try { await navigator.clipboard.writeText(text); setCopied("yes"); } catch { setCopied("failed"); }
    };

    return (
        <>
            <RepoHeader owner={owner} repo={repo} tab="summary" branch={branch} />
            {state.status === "loading" && <p role="status" className={muted}>Loading...</p>}
            {state.status === "error" && <Notice tone="error" action={<button onClick={() => void load()} className={secondary}>Try again</button>}>{state.message}</Notice>}
            {state.status === "ready" && !summary && <Notice action={<Link href={`/repos/${owner}/${repo}/review`} className={primary}>Go to the review</Link>}>There is no review of this branch yet. Run a scan first.</Notice>}
            {summary && (
                <section className={`${panel} p-4 sm:p-6 space-y-4`}>
                    <div>
                        <h2 className={`text-lg font-bold ${strong}`}>Summary for your client</h2>
                        <p className={muted}>Edit it, then copy it. We never send it. File names are left out unless you add them, and it never contains code.</p>
                    </div>
                    <div className="flex flex-wrap gap-4 items-center text-sm">
                        {summary.scans.length > 0 && (
                            <label className={`flex flex-wrap items-center gap-2 ${strong}`}>Compare with
                                <select value={summary.from ?? ""} onChange={(event) => void load(event.target.value)} className="rounded border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-900 px-2 py-1">
                                    {summary.scans.map((scan) => <option key={scan.id} value={scan.id}>{shortSha(scan.commitSha)}, {when(scan.scannedAt)}</option>)}
                                </select>
                            </label>
                        )}
                        <label className={`flex items-center gap-2 ${strong}`}>
                            <input type="checkbox" checked={withFiles} disabled={edited} onChange={(event) => { setWithFiles(event.target.checked); setText(event.target.checked ? summary.withFiles : summary.text); }} />
                            Add file names
                        </label>
                        {edited && <button onClick={() => void load(summary.from ?? undefined)} className={link}>Undo my edits</button>}
                    </div>
                    <textarea aria-label="Summary text" value={text} onChange={(event) => { setText(event.target.value); setEdited(true); setCopied(null); }} rows={24}
                        className={`w-full rounded-lg border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-900 p-4 font-mono text-sm ${strong}`} />
                    <div className="flex flex-wrap items-center gap-3">
                        <button onClick={copy} className={primary}>Copy text</button>
                        <p role="status" className={muted}>{copied === "yes" ? "Copied." : copied === "failed" ? "Your browser blocked copying. Select the text and copy it yourself." : ""}</p>
                    </div>
                </section>
            )}
        </>
    );
}

export default function SummaryPage() {
    return <Layout><div className="max-w-4xl mx-auto px-4 py-8 space-y-5"><Suspense fallback={null}><Summary /></Suspense></div></Layout>;
}
