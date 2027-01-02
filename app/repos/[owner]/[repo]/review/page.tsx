"use client";

import { Suspense, useCallback, useEffect, useRef, useState } from "react";
import { useParams, useSearchParams } from "next/navigation";
import { RefreshCw } from "lucide-react";
import Layout from "@/app/components/Layout";
import FindingDetail, { stateOf } from "@/app/components/review/FindingDetail";
import UpgradePrompt from "@/app/components/review/UpgradePrompt";
import { Notice, RepoHeader, SignIn, Tag, count, muted, panel, primary, secondary, shortSha, strong, when } from "@/app/components/review/ui";
import type { EarlierFinding, HeadCheck, Workspace, WorkspaceFinding } from "@/app/lib/review/workspace";
import { useFixPullRequests } from "@/app/lib/use-fix-pull-requests";
import { useRepoScan } from "@/app/lib/use-repo-scan";

type Shown = WorkspaceFinding | EarlierFinding;
type Answer = { workspace: Workspace | null; head: HeadCheck | null };
type State = { status: "loading" } | { status: "signed-out" } | { status: "error"; message: string } | ({ status: "ready" } & Answer);

const FILTERS = [
    ["attention", "Needs attention"], ["new", "New"], ["pr", "Pull requests"], ["all", "All"], ["earlier", "Gone or not checked"],
] as const;
type Filter = (typeof FILTERS)[number][0];

function select(workspace: Workspace, filter: Filter): Shown[] {
    const { findings, earlier } = workspace;
    if (filter === "new") return findings.filter(({ state }) => state === "new");
    if (filter === "pr") return [...findings, ...earlier].filter(({ pullRequest }) => pullRequest);
    if (filter === "earlier") return earlier;
    if (filter === "all") return findings;
    return findings.filter(({ kind, feedback }) => kind === "problem" && feedback !== "not_an_issue");
}

function Review() {
    const { owner, repo } = useParams<{ owner: string; repo: string }>();
    const query = useSearchParams();
    const branch = query.get("branch");
    const filter = (FILTERS.find(([key]) => key === query.get("show"))?.[0] ?? "attention") as Filter;
    const selectedId = query.get("finding");
    const [state, setState] = useState<State>({ status: "loading" });
    const [upgrading, setUpgrading] = useState(false);
    const [limited, setLimited] = useState(false);
    const [branches, setBranches] = useState<string[] | null>(null);
    const listScroll = useRef(0);
    /** The person just opened a finding or went back, so the page may move. */
    const moved = useRef(false);
    const request = useRef(0);

    const address = useCallback((changes: Record<string, string | null>) => {
        const next = new URLSearchParams(query);
        for (const [key, value] of Object.entries(changes)) { if (value) next.set(key, value); else next.delete(key); }
        return `/repos/${owner}/${repo}/review${next.size > 0 ? `?${next}` : ""}`;
    }, [query, owner, repo]);
    const go = useCallback((changes: Record<string, string | null>, replace = false) => window.history[replace ? "replaceState" : "pushState"](null, "", address(changes)), [address]);

    const load = useCallback(async (live = false) => {
        const mine = ++request.current;
        const params = new URLSearchParams({ ...(branch && { branch }), ...(live && { live: "1" }) });
        try {
            const res = await fetch(`/api/repos/${owner}/${repo}/review?${params}`, { cache: "no-store" });
            const data = await res.json();
            if (mine !== request.current) return;
            if (res.status === 401) setState({ status: "signed-out" });
            else if (!res.ok) throw new Error(data.error);
            else setState((old) => ({ status: "ready", workspace: data.workspace, head: data.head ?? (old.status === "ready" ? old.head : null) }));
        } catch (error) {
            if (mine !== request.current) return;
            // Saved results stay on the page when only the check with GitHub failed.
            setState((old) => (old.status === "ready" ? old : { status: "error", message: (error instanceof Error && error.message) || "The review could not be loaded." }));
        }
    }, [owner, repo, branch]);
    const loadAll = useCallback(async () => { await load(); await load(true); }, [load]);

    const scan = useRepoScan(owner, repo, loadAll);
    const { follow } = scan;
    const fixes = useFixPullRequests(owner, repo, state.status === "ready" ? state.workspace?.scan?.id ?? "" : "", useCallback(() => setUpgrading(true), []), () => void load());

    useEffect(() => {
        const timer = setTimeout(() => void loadAll(), 0);
        return () => clearTimeout(timer);
    }, [loadAll]);

    const wasScanning = useRef(false);
    const { scanning } = scan;
    useEffect(() => {
        const ended = wasScanning.current && !scanning;
        wasScanning.current = scanning;
        if (!ended) return;
        // A failed scan is shown too, with the last good review.
        const timer = setTimeout(() => void load(true), 0);
        return () => clearTimeout(timer);
    }, [scanning, load]);

    const workspace = state.status === "ready" ? state.workspace : null;
    const runningId = workspace?.running?.id;
    useEffect(() => {
        if (!runningId) return;
        const timer = setTimeout(() => follow(runningId), 0);
        return () => clearTimeout(timer);
    }, [runningId, follow]);

    const shown = workspace ? select(workspace, filter) : [];
    const selected = workspace && selectedId ? [...workspace.findings, ...workspace.earlier].find(({ trackId }) => trackId === selectedId) ?? null : null;
    const open = (finding: Shown) => {
        if (!selectedId) listScroll.current = window.scrollY;
        setUpgrading(false);
        go({ finding: finding.trackId }, Boolean(selectedId));
        moved.current = true;
    };
    const back = () => { go({ finding: null }, true); moved.current = true; };
    const selectedTrack = selected?.trackId;
    // Runs when the chosen finding, or the list, is really on the page.
    useEffect(() => {
        if (!moved.current) return;
        moved.current = false;
        if (!selectedTrack) return window.scrollTo(0, listScroll.current);
        document.getElementById(`finding-${selectedTrack}`)?.focus({ preventScroll: true });
        if (window.innerWidth < 1024) window.scrollTo(0, 0);
    }, [selectedTrack]);

    const feedback = async (finding: WorkspaceFinding, value: WorkspaceFinding["feedback"]) => {
        try {
            const res = await fetch(`/api/repos/${owner}/${repo}/review/feedback`, {
                method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ trackId: finding.trackId, feedback: value }),
            });
            if (!res.ok) return (await res.json().catch(() => ({}))).error || "Your answer was not saved. Please try again.";
            await load();
            return null;
        } catch {
            return "Your answer was not saved. Check your connection and try again.";
        }
    };
    const start = async (mode?: "changes") => {
        setLimited(await scan.start({ ...(branch && { branch }), mode }));
        // Also shows why it did not start, such as access that was taken away.
        await load(true);
    };
    const loadBranches = async () => {
        if (branches) return;
        const data = await fetch(`/api/repos/${owner}/${repo}/review/branches`).then((res) => res.json()).catch(() => ({}));
        setBranches(data.branches ?? []);
    };

    if (state.status === "signed-out") return <SignIn next={`/repos/${owner}/${repo}/review`}>Sign in to see the review of this repository.</SignIn>;
    const head = state.status === "ready" ? state.head : null;
    const last = workspace?.scan ?? null;
    const before = last?.previous ?? null;
    const files = before ? before.changedFiles.length + before.removedFiles.length : 0;
    const fresh = workspace?.findings.filter(({ state: one, kind }) => one === "new" && kind === "problem").length ?? 0;
    const here = address({ finding: selected?.trackId ?? null });
    const scanButton = (
        <button onClick={() => start(last ? "changes" : undefined)} disabled={scan.scanning} className={primary}>
            <RefreshCw size={16} className={scan.scanning ? "animate-spin" : ""} />
            {scan.scanning ? "Scanning..." : last ? "Review changes since last scan" : "Run first scan"}
        </button>
    );

    return (
        <>
            <RepoHeader owner={owner} repo={repo} tab="review" branch={branch} />

            {state.status === "loading" && <p role="status" className={muted}>Loading the review...</p>}
            {state.status === "error" && <Notice tone="error" title="The review could not be loaded" action={<button onClick={() => void loadAll()} className={secondary}>Try again</button>}>{state.message}</Notice>}

            {state.status === "ready" && (
                <section aria-label="Last review" className={`${panel} p-4 sm:p-5 space-y-3`}>
                    <div className="flex flex-wrap items-center justify-between gap-4">
                        <div className={`${muted} space-y-1`}>
                            <label className="flex flex-wrap items-center gap-2">Branch
                                <select value={workspace?.repo.branch ?? branch ?? ""} onFocus={() => void loadBranches()} onMouseDown={() => void loadBranches()}
                                    onChange={(event) => go({ branch: event.target.value, finding: null })}
                                    className={`max-w-56 rounded border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-900 px-2 py-1 ${strong}`}>
                                    {[...new Set([workspace?.repo.branch ?? branch ?? "", ...(branches ?? [])])].map((name) => <option key={name} value={name}>{name || "Default"}</option>)}
                                </select>
                            </label>
                            {last ? (
                                <p>Last good review: <span className={strong}>{when(last.scannedAt)}</span> at <span className="font-mono">{shortSha(last.commitSha)}</span></p>
                            ) : <p>No review of this branch yet.</p>}
                        </div>
                        {scanButton}
                    </div>

                    {last && (
                        <p className={`text-base ${strong}`}>
                            {!before ? `First review. ${count(workspace!.findings.length, "finding")} to start from. From the next review on, you see only what changed.`
                                : before.sameCode ? "Same revision as the review before. No code changed."
                                    : `${files === 0 ? "No reviewed file changed" : `${count(files, "file")} changed`} since ${shortSha(before.commitSha)}. ${fresh === 0 ? "No new problem found." : `${count(fresh, "new problem")} found.`}`}
                            {workspace!.openPullRequests > 0 && ` ${count(workspace!.openPullRequests, "fix pull request")} open.`}
                        </p>
                    )}
                    {last?.coverage && <p className={muted}>{last.coverage}</p>}
                    {scan.status && <p role="status" className={`text-sm font-medium ${strong}`}>{scan.status}</p>}
                    {before && files > 0 && (
                        <details className={muted}>
                            <summary className="cursor-pointer">Changed files</summary>
                            <ul className="mt-2 font-mono text-xs space-y-1 max-h-48 overflow-auto">
                                {before.changedFiles.map((file) => <li key={file} className="break-all">{file}</li>)}
                                {before.removedFiles.map((file) => <li key={file} className="break-all">{file} (removed)</li>)}
                            </ul>
                        </details>
                    )}
                </section>
            )}

            {limited && <UpgradePrompt benefit="Scan as often as you need" returnTo={here} onClose={() => setLimited(false)} />}
            {head?.state === "changed" && !scan.scanning && <Notice title="There is newer code on GitHub" action={<button onClick={() => start("changes")} className={secondary}>Review it now</button>}>These results are for {shortSha(last?.commitSha)}. The branch is now at {shortSha(head.sha)}.</Notice>}
            {head?.state === "denied" && <Notice tone="error" title="GitHub no longer gives us access to this repository" action={<a href={`/api/auth/github/start?next=${encodeURIComponent(here)}`} className={secondary}>Connect GitHub again</a>}>You still see your saved results. New scans and pull requests will not work until access is back.</Notice>}
            {head?.state === "unavailable" && <Notice tone="warning" action={<button onClick={() => void load(true)} className={secondary}>Check again</button>}>GitHub did not answer, so we do not know if there is newer code.</Notice>}
            {workspace?.lastFailure && !scan.scanning && <Notice tone="error" title="The last scan failed" action={<button onClick={() => start(last ? "changes" : undefined)} className={secondary}>Try again</button>}>{workspace.lastFailure.message}{last && " You still see the last good review."}</Notice>}
            {last?.partial && <Notice tone="warning" title="Part of this repository was not checked">Findings in files we did not read are marked &quot;Not checked&quot;, not fixed.</Notice>}
            {last && !last.current && <Notice tone="warning" action={<button onClick={() => start()} className={secondary}>Scan everything again</button>}>Our rules changed since this scan. The next scan reads every file again, and older findings cannot be compared.</Notice>}

            {last && workspace && (
                <div className="lg:grid lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)] gap-6 items-start">
                    <section aria-label="Findings" className={`${selected ? "hidden lg:block" : ""} space-y-3`}>
                        <div role="group" aria-label="Show" className="flex flex-wrap gap-2">
                            {FILTERS.map(([key, label]) => (
                                <button key={key} aria-pressed={filter === key} onClick={() => go({ show: key === "attention" ? null : key, finding: null }, true)}
                                    className={`rounded-full border px-3 py-1 text-sm ${filter === key ? "border-emerald-700 bg-emerald-700 text-white" : "border-gray-300 dark:border-gray-600 text-gray-700 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-800"}`}>
                                    {label} ({select(workspace, key).length})
                                </button>
                            ))}
                        </div>
                        {shown.length === 0 ? (
                            <div className={`${panel} p-6 space-y-3`}>
                                <p className={`font-semibold ${strong}`}>{filter === "attention" ? (last.partial ? "Nothing found in the files we read" : "Nothing needs your attention") : "Nothing to show here"}</p>
                                <p className={muted}>{filter === "attention" ? "Our rules found no likely bug. That is not proof that there is none, so still run your own tests before you release." : "Choose another list above."}</p>
                                {filter === "attention" && <a href={`/repos/${owner}/${repo}/review/summary${branch ? `?branch=${encodeURIComponent(branch)}` : ""}`} className={secondary}>Write the client summary</a>}
                            </div>
                        ) : (
                            <ul className={`${panel} divide-y divide-gray-200 dark:divide-gray-700 overflow-hidden`}>
                                {shown.map((finding, index) => {
                                    const tag = stateOf(finding);
                                    const priority = "priority" in finding && finding.priority;
                                    const firstOther = filter === "attention" && !priority && index > 0 && (shown[index - 1] as WorkspaceFinding).priority;
                                    return (
                                        <li key={finding.trackId}>
                                            {index === 0 && priority && filter === "attention" && <p className={`px-4 pt-3 text-xs font-semibold ${muted}`}>Look at these first</p>}
                                            {firstOther && <p className={`px-4 pt-3 text-xs font-semibold ${muted}`}>Then these</p>}
                                            <button onClick={() => open(finding)} aria-current={finding.trackId === selectedId ? "true" : undefined}
                                                className={`block w-full text-left px-4 py-3 space-y-1 hover:bg-gray-50 dark:hover:bg-gray-700/50 ${finding.trackId === selectedId ? "bg-emerald-50 dark:bg-emerald-950/30" : ""}`}>
                                                <span className="flex items-start justify-between gap-3">
                                                    <span className={`font-semibold text-sm ${strong}`}>{finding.title}</span>
                                                    <Tag tone={tag.tone}>{tag.text}</Tag>
                                                </span>
                                                <span className={`block font-mono text-xs break-all ${muted}`}>{finding.file}:{finding.line}</span>
                                            </button>
                                        </li>
                                    );
                                })}
                            </ul>
                        )}
                        {workspace.locked && (
                            <div className="space-y-2">
                                <p className={`text-sm ${strong}`}>This scan also found {[workspace.locked.bugs > 0 && count(workspace.locked.bugs, "possible bug"), workspace.locked.security > 0 && count(workspace.locked.security, "security finding")].filter(Boolean).join(" and ")}.</p>
                                <UpgradePrompt benefit="See them and create reviewed fix PRs" returnTo={address({ finding: workspace.locked.first })} />
                            </div>
                        )}
                    </section>
                    <div className={selected ? "" : "hidden lg:block"}>
                        {selected ? (
                            <FindingDetail key={selected.trackId} finding={selected} workspace={workspace} fixes={fixes} here={here} upgrading={upgrading} onUpgrade={setUpgrading} onFeedback={feedback} onBack={back} />
                        ) : (
                            <div className={`${panel} p-8 text-center ${muted}`}>{selectedId ? "This finding is not in the current review. It may belong to another branch or an older scan. Select one from the list." : "Select a finding to see why it matters and what to do."}</div>
                        )}
                    </div>
                </div>
            )}
            {selectedId && !selected && last && <p className={`lg:hidden ${muted}`}>The finding you opened is not in the current review.</p>}
        </>
    );
}

export default function ReviewPage() {
    return <Layout><div className="max-w-6xl mx-auto px-4 py-8 space-y-5"><Suspense fallback={null}><Review /></Suspense></div></Layout>;
}
