"use client";

import { useCallback, useState } from "react";
import { useParams } from "next/navigation";
import Link from "next/link";
import { RefreshCw, ScanSearch } from "lucide-react";
import EmptyFindings from "@/app/components/EmptyFindings";
import FixPullRequest from "@/app/components/FixPullRequest";
import Layout from "@/app/components/Layout";
import UpgradeModal from "@/app/components/UpgradeModal";
import { FINDING_TYPES, type FindingType } from "@/app/lib/finding-types";
import { describeCoverage } from "@/app/lib/scanner/coverage";
import { useFindings } from "@/app/lib/use-findings";
import { useFixPullRequests } from "@/app/lib/use-fix-pull-requests";
import { useRepoScan } from "@/app/lib/use-repo-scan";

const SEVERITIES = [
    { key: "critical", label: "Critical", active: "bg-red-600/10 border-red-600", hover: "hover:border-red-400", text: "text-red-700 dark:text-red-300", badge: "bg-red-600/20 text-red-700 dark:text-red-200 border-red-600" },
    { key: "high", label: "High", active: "bg-orange-500/10 border-orange-500", hover: "hover:border-orange-400", text: "text-orange-700 dark:text-orange-300", badge: "bg-orange-500/20 text-orange-700 dark:text-orange-200 border-orange-500" },
    { key: "medium", label: "Medium", active: "bg-yellow-500/10 border-yellow-500", hover: "hover:border-yellow-400", text: "text-yellow-700 dark:text-yellow-300", badge: "bg-yellow-500/20 text-yellow-700 dark:text-yellow-200 border-yellow-500" },
    { key: "low", label: "Low", active: "bg-blue-500/10 border-blue-500", hover: "hover:border-blue-400", text: "text-blue-700 dark:text-blue-300", badge: "bg-blue-500/20 text-blue-700 dark:text-blue-200 border-blue-500" },
];
const ALL = { key: "all", label: "All", active: "bg-purple-500/10 border-purple-500", hover: "hover:border-purple-400", text: "text-gray-900 dark:text-white" };

/** The results of one kind of finding: bugs, security issues or code smells. */
export default function FindingsPage({ type }: { type: FindingType }) {
    const { owner, repo } = useParams<{ owner: string; repo: string }>();
    const { title, what, path, answerKey, paid, breadcrumb } = FINDING_TYPES[type];

    const [filter, setFilter] = useState("all");
    const [showUpgrade, setShowUpgrade] = useState(false);
    const askUpgrade = useCallback(() => setShowUpgrade(true), []);
    const { findings, scanId, branch, scannedAt, coverage, loading, error, load } = useFindings(owner, repo, path, answerKey, askUpgrade);
    const { scanning, status, start } = useRepoScan(owner, repo, load);
    const fixes = useFixPullRequests(owner, repo, scanId, askUpgrade);

    const runScan = async () => { if (await start()) askUpgrade(); };
    const fileUrl = (file: string, line: number) =>
        `https://github.com/${owner}/${repo}/blob/${branch}/${file.split("/").map(encodeURIComponent).join("/")}#L${line}`;
    const shown = findings.filter(({ severity }) => filter === "all" || severity === filter);
    const count = (key: string) => key === "all" ? findings.length : findings.filter(({ severity }) => severity === key).length;

    return (
        <Layout>
            <div className="max-w-7xl mx-auto px-4 py-8 space-y-8 animate-in fade-in slide-in-from-bottom-4 duration-500">
                <nav aria-label="Breadcrumb" className="flex flex-wrap items-center gap-2 text-gray-500 dark:text-gray-400 text-sm mb-4">
                    <Link href="/repos" className="hover:text-gray-900 dark:hover:text-white">Repositories</Link>
                    <span>/</span>
                    <Link href={`/repos/${owner}/${repo}`} className="hover:text-gray-900 dark:hover:text-white break-all">{owner}/{repo}</Link>
                    <span>/</span>
                    <span className="text-gray-900 dark:text-white">{breadcrumb}</span>
                </nav>

                <div className="flex flex-wrap items-center justify-between gap-4 mb-8">
                    <div className="max-w-3xl">
                        <div className="flex flex-wrap items-center gap-3 mb-2">
                            <h1 className="text-3xl sm:text-4xl font-bold text-gray-900 dark:text-white">{title}</h1>
                            {paid && <span className="bg-purple-500/20 text-purple-700 dark:text-purple-300 px-3 py-1 rounded-full text-sm font-semibold">PRO</span>}
                        </div>
                        <p className="text-gray-500 dark:text-gray-400">
                            {status ?? (scannedAt ? `Found ${findings.length} ${findings.length === 1 ? what.replace(/s$/, "") : what}.` : loading ? "Loading results..." : "No scan results yet")}
                        </p>
                        {scannedAt && !scanning && (
                            <p className="mt-2 text-sm text-gray-500 dark:text-gray-400">
                                {coverage ? describeCoverage(coverage) : "This older scan did not record which files it read. Run a new scan to see that."}
                                {findings.length > 0 && " Findings come from fixed rules, so some can be false alarms. Check the code before you change it."}
                            </p>
                        )}
                    </div>
                    <Link href={`/repos/${owner}/${repo}/review`} className="ml-auto text-sm font-semibold text-emerald-700 dark:text-emerald-400 underline">See what changed in the release review</Link>
                    <button
                        onClick={runScan}
                        disabled={scanning}
                        className="flex items-center gap-2 bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 text-white px-4 py-2.5 rounded-lg font-semibold transition-all"
                    >
                        {scanning ? <RefreshCw size={18} className="animate-spin" /> : <ScanSearch size={18} />}
                        {scanning ? "Scanning..." : "Run Scan"}
                    </button>
                </div>

                <div className="grid grid-cols-2 md:grid-cols-5 gap-4 mb-8">
                    {[ALL, ...SEVERITIES].map(({ key, label, active, hover, text }) => (
                        <button
                            key={key}
                            onClick={() => setFilter(key)}
                            aria-pressed={filter === key}
                            className={`p-4 rounded-lg border-2 transition-all ${filter === key ? active : `bg-white dark:bg-gray-800 border-gray-200 dark:border-gray-700 ${hover}`}`}
                        >
                            <div className={`text-2xl font-bold ${text}`}>{count(key)}</div>
                            <div className="text-sm text-gray-500 dark:text-gray-400">{label}</div>
                        </button>
                    ))}
                </div>

                {loading ? (
                    <div className="text-center py-20 text-gray-500 dark:text-gray-400">Loading...</div>
                ) : scanning ? (
                    <div className="text-center py-20 rounded-2xl border border-gray-200 bg-white dark:bg-gray-800/60 dark:border-gray-700">
                        <RefreshCw size={48} className="animate-spin text-emerald-500 mx-auto mb-4" />
                        <h2 className="text-2xl font-bold text-gray-900 dark:text-white mb-2">Scanning Repository...</h2>
                        <p className="text-gray-500 dark:text-gray-400">{status}</p>
                    </div>
                ) : shown.length === 0 ? (
                    <div className="text-center py-20 rounded-2xl border border-gray-200 bg-white dark:bg-gray-800/60 dark:border-gray-700">
                        {findings.length === 0 ? (
                            <EmptyFindings what={what} error={error} scannedAt={scannedAt} coverage={coverage} onScan={runScan} onRetry={load} />
                        ) : (
                            <>
                                <h2 className="text-2xl font-bold text-gray-900 dark:text-white mb-2">No {what} with this severity</h2>
                                <p className="text-gray-500 dark:text-gray-400">Choose another severity to see the other results.</p>
                            </>
                        )}
                    </div>
                ) : (
                    <div className="space-y-4">
                        {error && <p role="alert" className="text-sm text-red-700 dark:text-red-300">{error}</p>}
                        {shown.map((finding) => (
                            <article
                                key={finding.id}
                                aria-labelledby={`title-${finding.id}`}
                                className="rounded-xl p-4 sm:p-6 border border-gray-200 bg-white shadow-sm hover:border-purple-400 dark:bg-gray-800/70 dark:border-gray-700 transition-all"
                            >
                                <span className={`inline-block mb-3 px-3 py-1 rounded-full text-xs font-semibold border ${SEVERITIES.find(({ key }) => key === finding.severity)?.badge}`}>
                                    {finding.severity.toUpperCase()}
                                </span>
                                <h3 id={`title-${finding.id}`} className="text-lg font-semibold text-gray-900 dark:text-white mb-2">{finding.explanation}</h3>
                                <p className="text-sm text-gray-500 dark:text-gray-400">
                                    <span className="font-mono break-all">{finding.fileName}</span>
                                    <span className="ml-3">Line {finding.line}</span>
                                </p>
                                {finding.suggestedFix && (
                                    <div className="my-4 bg-green-500/10 border-l-4 border-green-500 p-3 rounded">
                                        <div className="text-sm font-semibold text-green-700 dark:text-green-300 mb-1">Suggested fix</div>
                                        <div className="text-sm text-gray-700 dark:text-gray-200">{finding.suggestedFix}</div>
                                    </div>
                                )}
                                <FixPullRequest
                                    finding={finding}
                                    titleId={`title-${finding.id}`}
                                    fileUrl={fileUrl(finding.fileName, finding.line)}
                                    state={fixes.stateOf(type, finding.id)}
                                    onPrepare={() => fixes.prepare(type, finding.id)}
                                    onPublish={(preview) => fixes.publish(type, finding.id, preview)}
                                    onClose={() => fixes.close(type, finding.id)}
                                />
                            </article>
                        ))}
                    </div>
                )}
            </div>

            <UpgradeModal isOpen={showUpgrade} onClose={() => setShowUpgrade(false)} feature={paid && !scanId ? title : "Fix pull requests"} />
        </Layout>
    );
}
