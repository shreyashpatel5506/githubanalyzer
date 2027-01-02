import { useRef, useState } from "react";
import type { FindingType } from "@/app/lib/finding-types";
import type { Preview } from "@/app/lib/fix/operations";

export type FixState =
    | { step: "preparing" }
    | { step: "review"; preview: Preview; publishing: boolean; error?: string }
    | { step: "failed"; error: string; canRetry: boolean }
    | { step: "done"; prUrl: string; alreadyExisted: boolean };

/** Trying again cannot help here. The message tells the user what to do instead. */
const FINAL_CODES = ["STALE_SCAN", "OLD_SCAN", "FILE_CHANGED", "FINDING_NOT_FOUND", "MANUAL_FIX", "NO_FINDING", "GITHUB_SIGN_IN", "SIGN_IN", "UNREADABLE_FILE"];
const NO_ANSWER = "We did not get an answer. You can try again safely: a second try never opens a second pull request.";

/**
 * Fix pull requests of one page. Every state belongs to one finding of one scan, so a late answer
 * can only change the finding it was requested for. A scan belongs to one user and one repository.
 */
export function useFixPullRequests(owner: string, repo: string, scanId: string, onUpgrade: () => void, onPublished?: () => void) {
    const [states, setStates] = useState<Record<string, FixState | undefined>>({});
    /** Findings with a running request. Blocks a second click before the page is drawn again. */
    const running = useRef(new Set<string>());
    const keyOf = (type: FindingType, findingId: string) => `${scanId}/${type}/${findingId}`;

    const send = async (type: FindingType, findingId: string, step: "preview" | "create", preview?: Preview) => {
        const key = keyOf(type, findingId);
        if (running.current.has(key)) return;
        running.current.add(key);
        const set = (state: FixState | undefined) => setStates((all) => ({ ...all, [key]: state }));
        set(preview ? { step: "review", preview, publishing: true } : { step: "preparing" });
        try {
            const res = await fetch(`/api/repos/${owner}/${repo}/pr/${step}`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ type, scanId, issueId: findingId, previewId: preview?.id }),
            });
            const data = await res.json().catch(() => ({}));
            if (res.ok && (data.pr_url || data.prUrl)) {
                set({ step: "done", prUrl: data.pr_url || data.prUrl, alreadyExisted: step === "preview" || Boolean(data.alreadyExisted) });
                onPublished?.();
            }
            else if (res.ok && data.preview) set({ step: "review", preview: data.preview, publishing: false });
            else if (data.code === "PLAN_REQUIRED") {
                set(preview && { step: "review", preview, publishing: false });
                onUpgrade();
            } else {
                const error = data.error || NO_ANSWER;
                const canRetry = !FINAL_CODES.includes(data.code);
                set(preview && canRetry && data.code !== "REVIEW_FIRST" ? { step: "review", preview, publishing: false, error } : { step: "failed", error, canRetry });
            }
        } catch {
            set(preview ? { step: "review", preview, publishing: false, error: NO_ANSWER } : { step: "failed", error: NO_ANSWER, canRetry: true });
        } finally {
            running.current.delete(key);
        }
    };

    return {
        stateOf: (type: FindingType, findingId: string) => states[keyOf(type, findingId)],
        prepare: (type: FindingType, findingId: string) => send(type, findingId, "preview"),
        publish: (type: FindingType, findingId: string, preview: Preview) => send(type, findingId, "create", preview),
        close: (type: FindingType, findingId: string) => setStates((all) => ({ ...all, [keyOf(type, findingId)]: undefined })),
    };
}
