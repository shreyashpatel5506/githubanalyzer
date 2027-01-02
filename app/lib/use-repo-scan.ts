import { useCallback, useEffect, useRef, useState } from "react";
import { errorMessage } from "@/app/lib/errors";

const POLL_MS = 5000;
/** Six minutes. A larger repository needs longer than a small one. */
const MAX_POLLS = 72;

/** Starts a scan, follows it until it ends, and reports its progress as text. */
export function useRepoScan(owner: string, repo: string, onCompleted: () => Promise<unknown>) {
    const [scanning, setScanning] = useState(false);
    const [status, setStatus] = useState<string | null>(null);
    const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
    const completed = useRef(onCompleted);

    useEffect(() => {
        completed.current = onCompleted;
    }, [onCompleted]);

    // Stops polling when the page closes or shows another repository.
    const run = useRef(0);
    useEffect(() => () => {
        run.current++;
        if (timer.current) clearTimeout(timer.current);
    }, [owner, repo]);

    const follow = useCallback((scanId: string) => {
        const current = ++run.current;
        if (timer.current) clearTimeout(timer.current);
        setScanning(true);
        setStatus("Scanning repository files...");

        let polls = 0;
        const end = (text: string | null) => {
            setScanning(false);
            setStatus(text);
        };
        const poll = async () => {
            polls++;
            // One failed check must not leave the page stuck on "Scanning".
            const data = await fetch(`/api/scan/history?scanId=${scanId}`).then((res) => res.json()).catch(() => null);
            if (current !== run.current) return;
            const scan = data?.scans?.[0];

            if (scan?.status === "completed") {
                setStatus("Scan complete! Loading results...");
                await completed.current().catch((error) => console.error(error));
                if (current === run.current) end(null);
            } else if (scan?.status === "failed") {
                end(`Scan failed. ${scan.error_message || "Please try again."}`);
            } else if (polls < MAX_POLLS) {
                setStatus(`Analyzing code... (${polls * (POLL_MS / 1000)}s)`);
                timer.current = setTimeout(poll, POLL_MS);
            } else {
                end("Scan is taking too long. Please refresh to check results.");
            }
        };
        timer.current = setTimeout(poll, POLL_MS);
    }, []);

    /** Returns true when the plan does not allow the scan. */
    const start = useCallback(async (options: { branch?: string; mode?: "changes" } = {}): Promise<boolean> => {
        setScanning(true);
        setStatus("Starting scan...");
        try {
            const res = await fetch("/api/scan/enqueue", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ repoFullName: `${owner}/${repo}`, ...options }),
            });
            const data = await res.json();
            if (res.ok && data.unchanged) {
                setStatus(data.message);
                setScanning(false);
                return false;
            }
            if (res.ok) {
                follow(data.scanId);
                return false;
            }
            setStatus(data.error || "Failed to start scan");
            setScanning(false);
            return res.status === 403;
        } catch (error: unknown) {
            setStatus(errorMessage(error, "Failed to start scan"));
            setScanning(false);
            return false;
        }
    }, [owner, repo, follow]);

    return { scanning, status, start, follow };
}
