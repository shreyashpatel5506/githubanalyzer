import { useCallback, useEffect, useRef, useState } from "react";
import { errorMessage } from "@/app/lib/errors";
import type { FindingWithFix } from "@/app/lib/fix/findings";
import type { ScanCoverage } from "@/app/lib/scanner/coverage";

const LOAD_ERROR = "We could not load the results. Please try again.";

export type Results = { findings: FindingWithFix[]; scanId: string; branch: string; scannedAt: string | null; coverage: ScanCoverage | null };
const NO_RESULTS: Results = { findings: [], scanId: "", branch: "main", scannedAt: null, coverage: null };

/** Loads the findings of the latest scan. Only the answer to the newest request is shown. */
export function useFindings(owner: string, repo: string, path: string, key: string, onUpgrade: () => void) {
    const [results, setResults] = useState<Results>(NO_RESULTS);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState<string | null>(null);
    const newest = useRef(0);
    const upgrade = useRef(onUpgrade);
    useEffect(() => { upgrade.current = onUpgrade; }, [onUpgrade]);

    const load = useCallback(async () => {
        const request = ++newest.current;
        try {
            const res = await fetch(`/api/repos/${owner}/${repo}/${path}`);
            const data = await res.json();
            if (request !== newest.current) return;
            if (res.status === 403) upgrade.current();
            if (!res.ok) throw new Error(data.error || LOAD_ERROR);
            setResults({
                findings: data[key] || [], scanId: data.scanId || "", branch: data.scannedBranch || "main",
                scannedAt: data.scannedAt || null, coverage: data.coverage || null,
            });
            setError(null);
        } catch (err: unknown) {
            if (request === newest.current) setError(errorMessage(err, LOAD_ERROR));
        } finally {
            if (request === newest.current) setLoading(false);
        }
    }, [owner, repo, path, key]);

    useEffect(() => {
        void load();
        return () => { newest.current++; };
    }, [load]);

    return { ...results, loading, error, load };
}
