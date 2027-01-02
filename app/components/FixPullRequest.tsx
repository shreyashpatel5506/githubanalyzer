import { ExternalLink, GitPullRequest, RefreshCw } from "lucide-react";
import type { FindingWithFix } from "@/app/lib/fix/findings";
import type { Preview } from "@/app/lib/fix/operations";
import type { FixState } from "@/app/lib/use-fix-pull-requests";

const LINE_STYLES = {
    same: ["text-gray-600 dark:text-gray-300", " "],
    removed: ["bg-red-500/15 text-red-800 dark:text-red-200", "-"],
    added: ["bg-green-500/15 text-green-800 dark:text-green-200", "+"],
} as const;

const primary = "flex items-center gap-2 bg-emerald-700 hover:bg-emerald-800 text-white px-4 py-2 rounded-lg transition-all text-sm disabled:opacity-60";
const secondary = "flex items-center gap-2 bg-gray-100 hover:bg-gray-200 text-gray-900 dark:bg-gray-700 dark:hover:bg-gray-600 dark:text-white px-4 py-2 rounded-lg transition-all text-sm disabled:opacity-60";

interface Props {
    finding: Pick<FindingWithFix, "manualFix" | "prUrl">;
    /** ID of the finding's title, which tells screen readers what the buttons belong to. */
    titleId: string;
    fileUrl: string;
    repoFullName?: string;
    state?: FixState;
    onPrepare: () => void;
    onPublish: (preview: Preview) => void;
    onClose: () => void;
}

/** The buttons of one finding, and everything that happens after they are used. */
export default function FixPullRequest({ finding, titleId, fileUrl, repoFullName, state, onPrepare, onPublish, onClose }: Props) {
    const done = state?.step === "done" ? state : finding.prUrl ? { prUrl: finding.prUrl, alreadyExisted: false } : null;
    const error = !done && (state?.step === "failed" || state?.step === "review") ? state.error : undefined;
    const mayRetry = state?.step !== "failed" || state.canRetry;

    return (
        <div className="space-y-3">
            <div className="flex flex-wrap gap-3">
                <a href={fileUrl} target="_blank" rel="noopener noreferrer" aria-describedby={titleId} className={secondary}>
                    <ExternalLink size={16} /> Open in GitHub
                </a>
                {done ? (
                    <a href={done.prUrl} target="_blank" rel="noopener noreferrer" aria-describedby={titleId} className={primary}>
                        <GitPullRequest size={16} /> View PR
                    </a>
                ) : !finding.manualFix && state?.step !== "review" && mayRetry && (
                    <button onClick={onPrepare} disabled={state?.step === "preparing"} aria-describedby={titleId} className={primary}>
                        {state?.step === "preparing" ? <RefreshCw size={16} className="animate-spin" /> : <GitPullRequest size={16} />}
                        {state?.step === "preparing" ? "Preparing fix..." : state?.step === "failed" ? "Try again" : "Generate Fix PR"}
                    </button>
                )}
            </div>

            {!done && finding.manualFix && <p className="text-sm text-gray-500 dark:text-gray-400">{finding.manualFix}</p>}

            {!done && state?.step === "review" && (
                <section aria-label="Suggested change" className="rounded-lg border border-gray-300 dark:border-gray-600 overflow-hidden">
                    <div className="px-4 py-3 text-sm text-gray-700 dark:text-gray-200 bg-gray-50 dark:bg-gray-800">
                        <p><strong>Check this change.</strong> The pull request will change only these lines in <span className="font-mono break-all">{state.preview.file}</span>, on a new branch based on {state.preview.baseBranch}{repoFullName && <> in <span className="break-all">{repoFullName}</span></>}.</p>
                        <p className="mt-1 text-gray-500 dark:text-gray-400">AI wrote it and your tests were not run. Nothing is on GitHub yet.</p>
                        <p className="mt-1 text-gray-500 dark:text-gray-400">We checked that the file can still be read as code, that this problem is no longer found, and that no other finding changed. Creating it is included in your plan. We never merge it.</p>
                    </div>
                    <div className="overflow-x-auto font-mono text-xs leading-6" tabIndex={0} role="group" aria-label="Changed lines">
                        <div className="min-w-max">
                            {state.preview.lines.map((line, index) => (
                                <div key={index} data-kind={line.kind} className={`px-4 whitespace-pre ${LINE_STYLES[line.kind][0]}`}>
                                    <span className="inline-block w-12 select-none opacity-70">{line.number}</span>
                                    {LINE_STYLES[line.kind][1]} {line.text}
                                </div>
                            ))}
                        </div>
                    </div>
                    <div className="flex flex-wrap gap-3 p-4">
                        <button onClick={() => onPublish(state.preview)} disabled={state.publishing} className={primary}>
                            {state.publishing ? <RefreshCw size={16} className="animate-spin" /> : <GitPullRequest size={16} />}
                            {state.publishing ? "Creating pull request..." : error ? "Try again" : "Create pull request"}
                        </button>
                        <button onClick={onClose} disabled={state.publishing} className={secondary}>Close</button>
                    </div>
                </section>
            )}

            {error && <p role="alert" className="text-sm text-red-700 dark:text-red-300">{error}</p>}
            <p role="status" className={state?.step === "done" ? "text-sm text-emerald-700 dark:text-emerald-300" : "sr-only"}>
                {state?.step === "done" ? (state.alreadyExisted ? "This finding already has a pull request." : "Pull request created.")
                    : state?.step === "preparing" ? "Preparing the fix." : state?.step === "review" ? "The suggested change is ready to check." : ""}
            </p>
        </div>
    );
}
