import { useState } from "react";
import { ArrowLeft, Check, Undo2 } from "lucide-react";
import FixPullRequest from "@/app/components/FixPullRequest";
import type { EarlierFinding, Workspace, WorkspaceFinding } from "@/app/lib/review/workspace";
import type { useFixPullRequests } from "@/app/lib/use-fix-pull-requests";
import UpgradePrompt from "./UpgradePrompt";
import { Notice, Tag, link, muted, panel, primary, secondary, shortSha, strong } from "./ui";

type Shown = WorkspaceFinding | EarlierFinding;
const isCurrent = (finding: Shown): finding is WorkspaceFinding => "findingId" in finding;

/** One word about where a problem is in its life. */
export function stateOf(finding: Shown): { text: string; tone: "info" | "good" | "warning" } {
    const pull = finding.pullRequest;
    if (pull?.verification === "verified") return { text: "Fix verified", tone: "good" };
    if (pull?.state === "merged" && pull.verification !== "still_detected") return { text: "PR merged, not checked yet", tone: "warning" };
    if (!isCurrent(finding)) return finding.status === "not_detected" ? { text: "No longer detected", tone: "good" } : { text: "Not checked", tone: "warning" };
    if (pull?.state === "open") return { text: "PR open", tone: "info" };
    if (finding.feedback === "not_an_issue") return { text: "Dismissed", tone: "info" };
    return finding.state === "new" ? { text: "New", tone: "warning" } : finding.state === "open" ? { text: "Still open", tone: "info" } : { text: "In first scan", tone: "info" };
}

interface Props {
    finding: Shown;
    workspace: Workspace;
    fixes: ReturnType<typeof useFixPullRequests>;
    /** Where the person comes back to after paying. */
    here: string;
    upgrading: boolean;
    onUpgrade: (open: boolean) => void;
    onFeedback: (finding: WorkspaceFinding, feedback: WorkspaceFinding["feedback"]) => Promise<string | null>;
    onBack: () => void;
}

export default function FindingDetail({ finding, workspace, fixes, here, upgrading, onUpgrade, onFeedback, onBack }: Props) {
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const { repo, scan, canFix } = workspace;
    const titleId = `finding-${finding.trackId}`;
    const fileUrl = `https://github.com/${repo.fullName}/blob/${scan?.commitSha ?? repo.branch}/${finding.file.split("/").map(encodeURIComponent).join("/")}#L${finding.line}`;
    const state = stateOf(finding);
    const pull = finding.pullRequest;

    const answer = async (current: WorkspaceFinding, feedback: WorkspaceFinding["feedback"]) => {
        setSaving(true);
        setError(await onFeedback(current, feedback));
        setSaving(false);
    };

    return (
        <article aria-labelledby={titleId} className={`${panel} p-4 sm:p-6 space-y-5`}>
            <button onClick={onBack} className={`lg:hidden ${secondary}`}><ArrowLeft size={16} /> Back to the list</button>
            <div className="space-y-2">
                <div className="flex flex-wrap gap-2">
                    <Tag tone={state.tone}>{state.text}</Tag>
                    {isCurrent(finding) && <Tag>{finding.kind === "maintainability" ? "Suggestion" : finding.needsContext ? "Needs context" : `${finding.severity[0].toUpperCase()}${finding.severity.slice(1)} impact`}</Tag>}
                </div>
                <h2 id={titleId} tabIndex={-1} className={`text-xl font-bold outline-none ${strong}`}>{finding.title}</h2>
                <p className={muted}>
                    <a href={fileUrl} target="_blank" rel="noopener noreferrer" className={`font-mono break-all ${link}`}>{finding.file}:{finding.line}</a> at revision {shortSha(scan?.commitSha)}
                </p>
            </div>

            {isCurrent(finding) ? (
                <>
                    <dl className="space-y-3 text-sm">
                        {finding.trigger && <Row name="When it happens">{finding.trigger}</Row>}
                        <Row name="What goes wrong">{finding.consequence}</Row>
                        <Row name="What we saw">{finding.explanation}</Row>
                        {finding.nextStep && <Row name="Smallest safe step">{finding.nextStep}</Row>}
                        <Row name="How to check the repair">{finding.verify}</Row>
                        <Row name="How sure we are">
                            {finding.needsContext ? "The pattern is there, but only you know if it is intended. Check this before you change anything."
                                : "The rule matches the code exactly. We read the code and did not run it."}
                            {finding.unclear && " It looks the same as more than one earlier finding, so we cannot say which one it is."}
                            {finding.state === "new" && " It is new since your last scan. That does not prove which commit caused it."}
                        </Row>
                    </dl>

                    {upgrading && !canFix ? (
                        <UpgradePrompt benefit="Create reviewed fix PRs" returnTo={here} onClose={() => onUpgrade(false)} />
                    ) : (
                        <FixPullRequest
                            finding={{ manualFix: finding.manualFix, prUrl: pull && pull.state !== "closed" && pull.verification !== "still_detected" ? pull.url : null }}
                            titleId={titleId} fileUrl={fileUrl} repoFullName={repo.fullName}
                            state={fixes.stateOf(finding.type, finding.findingId)}
                            onPrepare={() => (canFix ? fixes.prepare(finding.type, finding.findingId) : onUpgrade(true))}
                            onPublish={(preview) => fixes.publish(finding.type, finding.findingId, preview)}
                            onClose={() => fixes.close(finding.type, finding.findingId)}
                        />
                    )}
                    {pull?.state === "merged" && !pull.verification && <p className={muted}>The pull request is merged. Scan the new revision to see if the problem is gone.</p>}
                    {pull?.verification === "still_detected" && <p className={muted}>An <a className={link} href={pull.url} target="_blank" rel="noopener noreferrer">earlier pull request</a> was merged, but a later scan still found this problem.</p>}
                    {pull?.state === "closed" && <p className={muted}>An <a className={link} href={pull.url} target="_blank" rel="noopener noreferrer">earlier pull request</a> was closed without a merge.</p>}

                    <div className="border-t border-gray-200 dark:border-gray-700 pt-4 space-y-3">
                        {finding.feedback === "not_an_issue" ? (
                            <div className="flex flex-wrap items-center gap-3">
                                <p className={muted}>You said this is not an issue. It comes back if the code around it changes.</p>
                                <button disabled={saving} onClick={() => answer(finding, null)} className={secondary}><Undo2 size={16} /> Undo</button>
                            </div>
                        ) : (
                            <div role="group" aria-label="Was this finding right?" className="flex flex-wrap items-center gap-3">
                                <button disabled={saving} aria-pressed={finding.feedback === "useful"} onClick={() => answer(finding, finding.feedback === "useful" ? null : "useful")} className={finding.feedback === "useful" ? primary : secondary}>
                                    {finding.feedback === "useful" && <Check size={16} />} Useful
                                </button>
                                <button disabled={saving} onClick={() => answer(finding, "not_an_issue")} className={secondary}>Not an issue</button>
                            </div>
                        )}
                        {error && <p role="alert" className="text-sm text-red-700 dark:text-red-300">{error}</p>}
                    </div>
                </>
            ) : (
                <div className="space-y-3">
                    <Notice tone={state.tone}>
                        {pull?.verification === "verified" ? "The pull request was merged, and a later scan read the file and no longer found this problem."
                            : finding.status === "not_detected" ? "The last scan read this place and no longer found the problem. That does not prove why it is gone."
                                : "The last scan could not check this again. The file was not read, the rules changed, or there are several identical places."}
                    </Notice>
                    {pull && <a href={pull.url} target="_blank" rel="noopener noreferrer" className={secondary}>View PR</a>}
                </div>
            )}
        </article>
    );
}

function Row({ name, children }: { name: string; children: React.ReactNode }) {
    return <div><dt className={`font-semibold ${strong}`}>{name}</dt><dd className="text-gray-700 dark:text-gray-300 break-words">{children}</dd></div>;
}
