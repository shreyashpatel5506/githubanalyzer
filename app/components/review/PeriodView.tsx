import Link from "next/link";
import type { Evidence, PeriodReport } from "@/app/lib/review/period";
import { count, dayOf, link, muted, panel, strong } from "./ui";

const LINES: Array<[keyof PeriodReport & ("revisions" | "found" | "useful" | "opened" | "merged" | "verified" | "gone" | "open"), string, string]> = [
    ["revisions", "Revisions reviewed", "Each revision of a branch counts once."],
    ["found", "New problems found", "Not there in the scan before."],
    ["useful", "Findings you marked useful", "Your own answers."],
    ["opened", "Fix pull requests created", "Created by you from a reviewed change."],
    ["merged", "Fix pull requests merged", "As GitHub reports it."],
    ["verified", "Fixes verified", "Merged, and a later scan no longer found the problem."],
    ["gone", "Problems no longer detected", "For any reason, also without our pull request."],
    ["open", "Still open now", "Without the ones you dismissed."],
];

/** Every number opens the list it was counted from. */
export default function PeriodView({ report }: { report: PeriodReport }) {
    if (report.revisions.length === 0) {
        return <div className={`${panel} p-6`}><p className={`font-semibold ${strong}`}>No code was reviewed in this period</p><p className={muted}>So there is nothing to report since {dayOf(report.from)}. <Link href="/repos" className={link}>Open a repository</Link> when you have new code.</p></div>;
    }
    return (
        <div className="space-y-3">
            {report.unchanged.length > 0 && <p className={muted}>No code changed between reviews in {report.unchanged.join(", ")}.</p>}
            <div className={`${panel} divide-y divide-gray-200 dark:divide-gray-700`}>
                {LINES.map(([key, name, hint]) => {
                    const list: Evidence[] = report[key];
                    const row = <span className="flex items-baseline justify-between gap-4"><span><span className={`font-medium ${strong}`}>{name}</span><span className={`block ${muted}`}>{hint}</span></span><span className={`text-xl font-bold tabular-nums ${strong}`}>{list.length}</span></span>;
                    return list.length === 0 ? <div key={key} className="px-4 py-3">{row}</div> : (
                        <details key={key} className="px-4 py-3">
                            <summary className="cursor-pointer list-none">{row}</summary>
                            <ul className="mt-3 space-y-1 text-sm max-h-72 overflow-auto">
                                {list.map((item) => <li key={item.id} className="break-words">{item.external ? <a href={item.href} target="_blank" rel="noopener noreferrer" className={link}>{item.text}</a> : <Link href={item.href} className={link}>{item.text}</Link>}</li>)}
                            </ul>
                        </details>
                    );
                })}
            </div>
            {report.agent.reviews > 0 && <p className={muted}>The Review Agent did {count(report.agent.reviews, "review")} and prepared {count(report.agent.prepared, "change")} for you to check.</p>}
        </div>
    );
}
