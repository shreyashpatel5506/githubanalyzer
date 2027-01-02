"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { Notice, Tag, link, muted, panel, primary, secondary, signInUrl, strong } from "@/app/components/review/ui";
import type { DiffLine } from "@/app/lib/fix/patch";
import type { Check, Sample } from "@/app/lib/demo/sample";

const STEPS = ["Last release", "New commit", "The problem", "The fix", "Next review"];
const KINDS = { same: ["text-gray-700 dark:text-gray-300", " "], removed: ["bg-red-500/15 text-red-800 dark:text-red-200", "-"], added: ["bg-green-500/15 text-green-800 dark:text-green-200", "+"] } as const;

function Diff({ lines, label }: { lines: DiffLine[]; label: string }) {
    return (
        <div role="group" aria-label={label} tabIndex={0} className="overflow-x-auto rounded-lg border border-gray-300 dark:border-gray-600 font-mono text-xs leading-6">
            <div className="min-w-max py-1">{lines.map((line, index) => <div key={index} className={`px-4 whitespace-pre ${KINDS[line.kind][0]}`}><span className="inline-block w-8 opacity-70 select-none">{line.number}</span>{KINDS[line.kind][1]} {line.text}</div>)}</div>
        </div>
    );
}

function Checks({ checks }: { checks: Check[] }) {
    return (
        <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
                <thead className={muted}><tr><th className="py-2 pr-4 font-medium">Orders in the list</th><th className="py-2 pr-4 font-medium">Expected</th><th className="py-2 pr-4 font-medium">Actual</th><th className="py-2 font-medium">Result</th></tr></thead>
                <tbody className={strong}>{checks.map((check) => <tr key={check.input} className="border-t border-gray-200 dark:border-gray-700"><td className="py-2 pr-4">{check.input}</td><td className="py-2 pr-4 font-mono">{check.expected}</td><td className="py-2 pr-4 font-mono">{check.actual}</td><td className="py-2"><Tag tone={check.pass ? "good" : "error"}>{check.pass ? "Pass" : "Fail"}</Tag></td></tr>)}</tbody>
            </table>
        </div>
    );
}

export default function SampleReview({ sample }: { sample: Sample }) {
    const [step, setStep] = useState(0);
    const heading = useRef<HTMLHeadingElement>(null);
    const last = step === STEPS.length - 1;
    const go = (next: number) => { setStep(next); requestAnimationFrame(() => heading.current?.focus()); };

    useEffect(() => {
        if (!last) return;
        // Counts finished samples without saying who finished one. The server ignores it unless counting is turned on.
        try {
            if (sessionStorage.getItem("claritycode-sample-done")) return;
            sessionStorage.setItem("claritycode-sample-done", "1");
        } catch { return; }
        void fetch("/api/measure", { method: "POST", body: JSON.stringify({ name: "sample_finished" }) }).catch(() => undefined);
    }, [last]);

    return (
        <div className="max-w-3xl mx-auto px-4 py-8 space-y-6">
            <header className="space-y-2">
                <Tag>Sample: a made-up shop</Tag>
                <h1 className={`text-2xl font-bold ${strong}`}>One bug, from the commit to a checked fix</h1>
                <p className={muted}>The shop and its orders are made up. The findings and test results on this page come from running our real scanner and this sample code. Nothing here touches GitHub.</p>
            </header>

            <ol className="flex flex-wrap gap-2" aria-label="Steps">
                {STEPS.map((name, index) => (
                    <li key={name}><button onClick={() => go(index)} aria-current={index === step ? "step" : undefined} className={`rounded-full border px-3 py-1 text-sm ${index === step ? "bg-emerald-700 border-emerald-700 text-white" : "border-gray-300 dark:border-gray-600 text-gray-700 dark:text-gray-300"}`}>{index + 1}. {name}</button></li>
                ))}
            </ol>

            <section className={`${panel} p-4 sm:p-6 space-y-4`}>
                <h2 ref={heading} tabIndex={-1} className={`text-xl font-bold outline-none ${strong}`}>
                    {["Everything worked in the last release", "Someone changed two lines", sample.title, "One line to check", "The next review checks again"][step]}
                </h2>
                {step === 0 && <>
                    <p className={muted}>The shop shows the customer&apos;s latest order in an email. The first review found {sample.findingsBefore === 0 ? "no problem" : `${sample.findingsBefore} problems`} in {sample.file}. We keep it as the starting point.</p>
                    <Checks checks={sample.baseline} />
                </>}
                {step === 1 && <>
                    <p className={muted}>A new commit changes {sample.file}. It looks harmless, and the code still compiles.</p>
                    <Diff lines={sample.change} label="The new commit" />
                </>}
                {step === 2 && <>
                    <div className="flex flex-wrap gap-2"><Tag tone="warning">New</Tag><Tag>High impact</Tag></div>
                    <p className={`font-mono text-sm ${strong}`}>{sample.file}:{sample.line}</p>
                    <dl className="text-sm space-y-3">
                        {[["When it happens", sample.trigger], ["What goes wrong", sample.consequence], ["What we saw", sample.explanation], ["Smallest safe step", sample.nextStep]].map(([name, text]) => <div key={name}><dt className={`font-semibold ${strong}`}>{name}</dt><dd className="text-gray-700 dark:text-gray-300">{text}</dd></div>)}
                    </dl>
                    <p className={muted}>The same checks on the new code:</p>
                    <Checks checks={sample.broken} />
                    <p className={muted}>In a real review we do not run your code. The rule finds this by reading it.</p>
                </>}
                {step === 3 && <>
                    <p className={muted}>You see the exact change before anything happens. In your own repository, this is where you choose to create one pull request or to close it.</p>
                    <Diff lines={sample.patch} label="The suggested change" />
                    <Checks checks={sample.repaired} />
                    <p className={muted}>This sample change was written in advance. In your repository AI writes it, and it must pass the same checks: still readable as code, this problem gone, no other finding changed.</p>
                </>}
                {step === 4 && <>
                    <Notice tone="good" title="No longer detected">After the change, the scanner finds {sample.findingsAfterFix === 0 ? "no problem" : sample.findingsAfterFix} in {sample.file}.</Notice>
                    <p className={muted}>In your repository, we call a fix &quot;verified&quot; only after you merge it and a later scan reads the new revision. From then on you see only what changed since the last review.</p>
                </>}
                <div className="flex flex-wrap gap-3 pt-2">
                    {step > 0 && <button onClick={() => go(step - 1)} className={secondary}>Back</button>}
                    {!last && <button onClick={() => go(step + 1)} className={primary}>{["See the new commit", "See what we found", "See the fix", "See the next review"][step]}</button>}
                    {last && <a href={signInUrl("/repos")} className={primary}>Scan my repository</a>}
                </div>
            </section>

            <section aria-labelledby="before" className="space-y-2">
                <h2 id="before" className={`text-lg font-bold ${strong}`}>Before you connect GitHub</h2>
                <ul className={`${muted} list-disc pl-5 space-y-1`}>
                    <li><strong>Permission.</strong> GitHub asks you for read and write access to all your repositories. It has no smaller choice for this kind of sign-in.</li>
                    <li><strong>Writing.</strong> We write only when you press &quot;Create pull request&quot;. We never merge.</li>
                    <li><strong>AI.</strong> A scan sends file names and findings. A fix sends up to 60 lines before and after the finding, with found passwords hidden.</li>
                    <li><strong>Saved.</strong> Findings, file names and the changes you prepare. Not whole files. The access key is saved encrypted.</li>
                    <li><strong>Leaving.</strong> Disconnect at any time in <Link href="/account" className={link}>Plan &amp; settings</Link>.</li>
                </ul>
            </section>
        </div>
    );
}
