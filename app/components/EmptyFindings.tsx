import { describeCoverage, type ScanCoverage } from "@/app/lib/scanner/coverage";
import { AlertTriangle, CheckCircle2, ScanSearch } from "lucide-react";

interface EmptyFindingsProps {
    /** What the page lists, for example "bugs". */
    what: string;
    error: string | null;
    scannedAt: string | null;
    coverage: ScanCoverage | null;
    onScan: () => void;
    onRetry: () => void;
}

/** Tells apart three empty lists: could not load, not scanned yet, and scanned without findings. */
export default function EmptyFindings({ what, error, scannedAt, coverage, onScan, onRetry }: EmptyFindingsProps) {
    const [Icon, iconColor, title, text, action, onAction] = error
        ? [AlertTriangle, "text-red-500", "Could not load results", error, "Try Again", onRetry] as const
        : scannedAt
            ? [CheckCircle2, "text-emerald-500", `No ${what} found`, `The scan on ${new Date(scannedAt).toLocaleDateString()} found no ${what} in the files it read. This does not prove that there are none. ${coverage ? describeCoverage(coverage) : ""}`, "Scan Again", onScan] as const
            : [ScanSearch, "text-gray-400", "No Scan Results Yet", `Run a scan to check your repository for ${what}.`, "Scan Now", onScan] as const;

    return (
        <>
            <Icon size={56} className={`mx-auto mb-4 ${iconColor}`} />
            <h2 className="text-2xl font-bold text-gray-900 dark:text-white mb-2">{title}</h2>
            <p className="text-gray-500 dark:text-gray-400 mb-6 px-4">{text}</p>
            <button
                onClick={onAction}
                className="inline-flex items-center gap-2 bg-emerald-600 hover:bg-emerald-700 text-white px-6 py-3 rounded-xl font-bold transition-all shadow-lg shadow-emerald-600/20"
            >
                <ScanSearch size={20} />
                {action}
            </button>
        </>
    );
}
