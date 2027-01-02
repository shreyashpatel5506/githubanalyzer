"use client";

import { Suspense, useCallback, useEffect, useState } from "react";
import { useParams, useSearchParams } from "next/navigation";
import Link from "next/link";
import Layout from "@/app/components/Layout";
import UpgradePrompt from "@/app/components/review/UpgradePrompt";
import { Notice, RepoHeader, SignIn, Tag, link, muted, panel, primary, secondary, shortSha, strong, when } from "@/app/components/review/ui";
import type { AgentState } from "@/app/api/repos/[owner]/[repo]/review/agent/route";
import type { InboxItem } from "@/app/lib/review/agent";

type State = { status: "loading" | "signed-out" } | { status: "error"; message: string } | { status: "ready"; data: AgentState };
const TONE = { off: "info", setup: "warning", watching: "good", paused: "warning", problem: "error" } as const;
const NAMES = { off: "Off", setup: "Setup required", watching: "Watching", paused: "Paused", problem: "Problem" };
const OUTCOMES: Record<string, string> = { no_change: "Nothing needs your attention", uncertain: "One thing to check", existing_pr: "Already has an open pull request", issue: "New problem", fix_ready: "New problem, with a prepared fix" };
const DECISIONS: Record<string, string> = { approved: "pull request created", dismissed: "dismissed", not_an_issue: "not an issue", stale: "replaced by a newer review" };
const JOBS: Record<string, string> = { queued: "Waiting", running: "Reviewing", failed: "Failed", superseded: "Covered by a newer push", cancelled: "Stopped" };
const KINDS = { same: ["text-gray-700 dark:text-gray-300", " "], removed: ["bg-red-500/15 text-red-800 dark:text-red-200", "-"], added: ["bg-green-500/15 text-green-800 dark:text-green-200", "+"] } as const;

function Item({ item, root, busy, onDecide }: { item: InboxItem; root: string; busy: boolean; onDecide: (decision: string) => void }) {
    const { finding, preview } = item;
    return (
        <article aria-labelledby={item.jobId} className={`${panel} p-4 sm:p-6 space-y-4`}>
            <div className="space-y-1">
                <div className="flex flex-wrap gap-2"><Tag tone="warning">{OUTCOMES[item.outcome]}</Tag>{!item.current && <Tag>Out of date</Tag>}</div>
                <h3 id={item.jobId} className={`text-lg font-bold ${strong}`}>{finding.title}</h3>
                <p className={muted}><span className="font-mono break-all">{finding.file}:{finding.line}</span> at revision {shortSha(item.reviewedSha)}, reviewed {when(item.finishedAt)}</p>
            </div>
            <div className="text-sm text-gray-700 dark:text-gray-300 space-y-2">
                {finding.trigger && <p><strong className={strong}>When it happens: </strong>{finding.trigger}</p>}
                <p><strong className={strong}>What goes wrong: </strong>{finding.consequence}</p>
                <p><strong className={strong}>How to check the repair: </strong>{finding.verify}</p>
                {item.coverage && <p className={muted}>{item.coverage}</p>}
                {item.note && <p className={muted}>{item.note}</p>}
            </div>
            {preview && (
                <section aria-label="Prepared change" className="space-y-2">
                    <div role="group" aria-label="Changed lines" tabIndex={0} className="overflow-x-auto rounded-lg border border-gray-300 dark:border-gray-600 font-mono text-xs leading-6">
                        <div className="min-w-max py-1">{preview.lines.map((line, index) => <div key={index} data-kind={line.kind} className={`px-4 whitespace-pre ${KINDS[line.kind][0]}`}><span className="inline-block w-10 opacity-70 select-none">{line.number}</span>{KINDS[line.kind][1]} {line.text}</div>)}</div>
                    </div>
                    <p className={muted}>AI wrote this change. It can still be read as code, this problem is gone and no other finding changed. Your tests were not run. Approving creates one pull request to {preview.baseBranch}. It is never merged for you.</p>
                </section>
            )}
            <div className="flex flex-wrap gap-3">
                {item.prUrl ? <a href={item.prUrl} target="_blank" rel="noopener noreferrer" className={primary}>View PR</a>
                    : preview && item.current ? <button disabled={busy} onClick={() => onDecide("approved")} className={primary}>{busy ? "Working..." : "Approve & create PR"}</button>
                        : <Link href={`${root}${root.includes("?") ? "&" : "?"}finding=${finding.trackId}`} className={primary}>Open the finding</Link>}
                <button disabled={busy} onClick={() => onDecide("dismissed")} className={secondary}>Dismiss</button>
                <button disabled={busy} onClick={() => onDecide("not_an_issue")} className={secondary}>Not an issue</button>
            </div>
        </article>
    );
}

function AgentTab() {
    const { owner, repo } = useParams<{ owner: string; repo: string }>();
    const branchParam = useSearchParams().get("branch");
    const api = `/api/repos/${owner}/${repo}/review/agent`;
    const [state, setState] = useState<State>({ status: "loading" });
    const [busy, setBusy] = useState<string | null>(null);
    const [message, setMessage] = useState<{ tone: "good" | "error"; text: string; url?: string } | null>(null);
    const [branches, setBranches] = useState<string[]>([]);
    const [branch, setBranch] = useState<string | null>(null);
    const [mode, setMode] = useState<"review" | "prepare">("review");
    const [secretShown, setSecretShown] = useState(false);

    const load = useCallback(async () => {
        try {
            const res = await fetch(api, { cache: "no-store" });
            const data = await res.json();
            if (res.status === 401) return setState({ status: "signed-out" });
            if (!res.ok) throw new Error(data.error);
            setState({ status: "ready", data });
        } catch (error) {
            setState((old) => (old.status === "ready" ? old : { status: "error", message: (error instanceof Error && error.message) || "The agent could not be loaded." }));
        }
    }, [api]);
    useEffect(() => {
        const timer = setTimeout(() => void load(), 0);
        return () => clearTimeout(timer);
    }, [load]);

    const data = state.status === "ready" ? state.data : null;
    const working = data?.history.some(({ status }) => status === "queued" || status === "running") ?? false;
    useEffect(() => {
        if (!working) return;
        const timer = setInterval(() => void load(), 4000);
        return () => clearInterval(timer);
    }, [working, load]);
    const canSetUp = !!data && data.enabled && data.canUse && !data.agent;
    useEffect(() => {
        if (canSetUp) void fetch(`/api/repos/${owner}/${repo}/review/branches`).then((res) => res.json()).then((answer) => setBranches(answer.branches ?? [])).catch(() => undefined);
    }, [canSetUp, owner, repo]);

    const act = async (action: string, extra: Record<string, unknown> = {}) => {
        if (busy) return;
        setBusy(String(extra.jobId ?? action));
        setMessage(null);
        try {
            const res = await fetch(api, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action, ...extra }) });
            const answer = await res.json().catch(() => ({}));
            if (res.ok) {
                setState({ status: "ready", data: answer });
                if (answer.result?.prUrl) setMessage({ tone: "good", text: answer.result.alreadyExisted ? "This pull request already exists." : "Pull request created.", url: answer.result.prUrl });
            } else {
                setMessage({ tone: "error", text: answer.error || "We did not get an answer. You can try again safely." });
                await load();
            }
        } catch {
            setMessage({ tone: "error", text: "We did not get an answer. You can try again safely: a second try never opens a second pull request." });
        } finally {
            setBusy(null);
        }
    };

    if (state.status === "signed-out") return <SignIn next={`/repos/${owner}/${repo}/review/agent`}>Sign in to set up the Review Agent.</SignIn>;
    const agent = data?.agent;
    const root = `/repos/${owner}/${repo}/review${agent && agent.branch !== data.defaultBranch ? `?branch=${encodeURIComponent(agent.branch)}` : ""}`;
    const chosen = branch ?? branchParam ?? data?.defaultBranch ?? "main";

    return (
        <>
            <RepoHeader owner={owner} repo={repo} tab="agent" branch={branchParam} />
            {state.status === "loading" && <p role="status" className={muted}>Loading...</p>}
            {state.status === "error" && <Notice tone="error" action={<button onClick={() => void load()} className={secondary}>Try again</button>}>{state.message}</Notice>}
            {data && (
                <>
                    <section aria-label="Agent status" className={`${panel} p-4 sm:p-5 flex flex-wrap items-center justify-between gap-4`}>
                        <div className="space-y-1">
                            <p className="flex flex-wrap items-center gap-2"><span className={`font-bold ${strong}`}>Review Agent</span><Tag tone={TONE[data.health.state]}>{NAMES[data.health.state]}</Tag></p>
                            <p className={muted}>{data.health.text}</p>
                            {agent && <p className={muted}>Branch {agent.branch}, {agent.mode === "prepare" ? "review and prepare one fix" : "review only"}</p>}
                        </div>
                        {agent && (
                            <div className="flex flex-wrap gap-3">
                                {agent.status === "active" ? <><button disabled={!!busy || working} onClick={() => act("run")} className={primary}>{working ? "Reviewing..." : "Run now"}</button><button disabled={!!busy} onClick={() => act("pause")} className={secondary}>Pause</button></>
                                    : <button disabled={!!busy} onClick={() => act("resume")} className={primary}>Resume</button>}
                                <button disabled={!!busy} onClick={() => act("disconnect")} className={secondary}>Disconnect</button>
                            </div>
                        )}
                    </section>

                    {message && <Notice tone={message.tone} action={message.url && <a href={message.url} target="_blank" rel="noopener noreferrer" className={secondary}>View PR</a>}>{message.text}</Notice>}

                    {!data.enabled && <Notice title="Not available yet">The Review Agent is not switched on for this site. You can review changes yourself at any time. <Link href={root} className={link}>Go to the review</Link></Notice>}
                    {data.enabled && !data.canUse && <UpgradePrompt benefit="Let the Review Agent check each push" returnTo={`/repos/${owner}/${repo}/review/agent`} />}

                    {canSetUp && (
                        <form onSubmit={(event) => { event.preventDefault(); void act("activate", { branch: chosen, mode }); }} className={`${panel} p-4 sm:p-6 space-y-5`}>
                            <h2 className={`text-lg font-bold ${strong}`}>Check every push to one branch</h2>
                            <label className={`flex flex-wrap items-center gap-3 text-sm ${strong}`}>Branch
                                <select value={chosen} onChange={(event) => setBranch(event.target.value)} className="rounded border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-900 px-2 py-1">
                                    {[...new Set([chosen, ...branches])].map((name) => <option key={name}>{name}</option>)}
                                </select>
                            </label>
                            <fieldset className={`space-y-2 text-sm ${strong}`}>
                                <legend className="font-semibold mb-2">What it may do</legend>
                                {([["review", "Review only", "Tells you here what needs attention. Uses no AI."], ["prepare", "Review + prepare one fix", "Also prepares at most one small change per push, for you to approve. Sends up to 60 lines before and after the problem to an AI provider, with found passwords hidden."]] as const).map(([value, name, text]) => (
                                    <label key={value} className="flex items-start gap-3"><input type="radio" name="mode" value={value} checked={mode === value} onChange={() => setMode(value)} className="mt-1" /><span><span className="font-medium">{name}</span><span className={`block ${muted}`}>{text}</span></span></label>
                                ))}
                            </fieldset>
                            <ul className={`${muted} list-disc pl-5 space-y-1`}>
                                <li>It reads the code of this branch with your GitHub access, also when you are away.</li>
                                <li>It never writes to GitHub, merges, emails or comments. Only your approval creates a pull request.</li>
                                <li>It is included in your plan. It stops after {data.usage.limits.reviews} reviews or {data.usage.limits.fixes} prepared fixes a month, for all your repositories. You never pay extra.</li>
                                <li>The first review is the starting point. After it, you hear only about what is new.</li>
                            </ul>
                            <button disabled={!!busy} className={primary}>{busy ? "Turning on..." : "Turn on"}</button>
                        </form>
                    )}

                    {agent && !agent.lastDeliveryAt && data.setup && (
                        <section aria-labelledby="setup" className={`${panel} p-4 sm:p-6 space-y-3 text-sm`}>
                            <h2 id="setup" className={`text-lg font-bold ${strong}`}>Connect GitHub&apos;s push messages</h2>
                            <p className={muted}>Until you do this, use &quot;Run now&quot;. GitHub does not tell us about pushes by itself.</p>
                            <ol className="list-decimal pl-5 space-y-2 text-gray-700 dark:text-gray-300">
                                <li>Open <a href={`https://github.com/${owner}/${repo}/settings/hooks/new`} target="_blank" rel="noopener noreferrer" className={link}>the webhook settings of this repository</a>.</li>
                                <li>Payload URL: <code className="break-all">{data.setup.url}</code></li>
                                <li>Content type: <code>application/json</code></li>
                                <li>Secret: {secretShown ? <code className="break-all">{data.setup.secret}</code> : <button onClick={() => setSecretShown(true)} className={link}>Show the secret</button>}</li>
                                <li>Choose &quot;Just the push event&quot; and save. GitHub sends a first message, and this box goes away.</li>
                            </ol>
                        </section>
                    )}

                    {agent && (
                        <section aria-labelledby="inbox" className="space-y-3">
                            <h2 id="inbox" className={`text-lg font-bold ${strong}`}>Waiting for you</h2>
                            {data.inbox.length === 0 && <p className={muted}>{working ? "A review is running." : "Nothing. You will see something here only when a push needs your attention."}</p>}
                            {data.inbox.map((item) => <Item key={item.jobId} item={item} root={root} busy={busy === item.jobId} onDecide={(decision) => void act("decide", { jobId: item.jobId, decision, previewId: item.preview?.id })} />)}
                        </section>
                    )}

                    {data.history.length > 0 && (
                        <section aria-labelledby="history" className="space-y-3">
                            <h2 id="history" className={`text-lg font-bold ${strong}`}>Earlier reviews</h2>
                            <ul className={`${panel} divide-y divide-gray-200 dark:divide-gray-700 text-sm`}>
                                {data.history.map((job) => (
                                    <li key={job.id} className="px-4 py-3 flex flex-wrap justify-between gap-2">
                                        <span className={strong}><span className="font-mono">{shortSha(job.sha)}</span> {job.status === "done" ? OUTCOMES[job.outcome ?? ""] : JOBS[job.status]}{job.decision && `, ${DECISIONS[job.decision]}`}</span>
                                        <span className={muted}>{when(job.at)}</span>
                                    </li>
                                ))}
                            </ul>
                            <p className={muted}>This month: {data.usage.used.reviews} of {data.usage.limits.reviews} reviews and {data.usage.used.fixes} of {data.usage.limits.fixes} prepared fixes. Pull requests are counted separately. <Link href="/reviews" className={link}>See this week</Link></p>
                        </section>
                    )}
                </>
            )}
        </>
    );
}

export default function AgentPage() {
    return <Layout><div className="max-w-4xl mx-auto px-4 py-8 space-y-5"><Suspense fallback={null}><AgentTab /></Suspense></div></Layout>;
}
