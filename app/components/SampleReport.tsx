"use client";

import { useState } from "react";
import { Bug, FileText, Github, ScanSearch } from "lucide-react";
import Link from "next/link";
import { Card, CardContent } from "./Card";

/** Made-up project. The messages and fixes are the ones the real scanner gives for these problems. */
const SAMPLE_BUGS = [
    {
        severity: "high",
        file: "src/services/payment.ts",
        line: 48,
        message: "Empty catch block suppresses errors and hides failures.",
        fix: "Log, wrap, or rethrow the error with meaningful context.",
    },
    {
        severity: "medium",
        file: "src/jobs/send-reminders.ts",
        line: 23,
        message: "Await inside loop can cause serial execution and timeout risk.",
        fix: "Batch independent async work with Promise.all where ordering is not required.",
    },
    {
        severity: "low",
        file: "src/utils/orders.ts",
        line: 12,
        message: "Array element access at index 0 without visible length guard may fail on empty arrays.",
        fix: "Guard with array length checks before accessing fixed indexes.",
    },
];

const SAMPLE_README = `# demo-shop

## Overview
A small online shop built with Next.js and TypeScript.

## Features
- Product list with search
- Cart and checkout
- Order reminders by email

## Tech Stack
- Next.js
- TypeScript
- PostgreSQL

## Architecture
Pages call the API routes, which use the services in src/services.

## Folder Structure
- app/ - pages and API routes
- src/services/ - payments and orders
- src/jobs/ - scheduled reminders

## Installation
npm install

## Usage
npm run dev

## API Documentation
- GET /api/products
- POST /api/orders

## Contribution Guide
Create a branch, make your change and open a pull request.

## License
MIT`;

const SEVERITY_TEXT: Record<string, string> = {
    high: "text-red-700 dark:text-red-300",
    medium: "text-yellow-700 dark:text-yellow-300",
    low: "text-blue-700 dark:text-blue-300",
};

const TABS = [
    { id: "bugs", label: "Bug scan", icon: Bug },
    { id: "readme", label: "AI README", icon: FileText },
] as const;

/** Fixed example for the home page. It runs no scan and calls no API. */
export default function SampleReport({ isSignedIn }: { isSignedIn: boolean }) {
    const [tab, setTab] = useState<(typeof TABS)[number]["id"]>("bugs");

    return (
        <section aria-labelledby="sample-report-title" className="max-w-4xl mx-auto px-4 pb-20">
            <div className="text-center mb-8">
                <span className="inline-block px-3 py-1 mb-4 rounded-full bg-emerald-500/10 border border-emerald-500/20 text-emerald-700 dark:text-emerald-400 text-xs font-bold">
                    SAMPLE REPORT
                </span>
                <h2 id="sample-report-title" className="text-3xl font-bold text-gray-900 dark:text-white mb-3">
                    See a sample GitHub bug scan and AI README
                </h2>
                <p className="text-gray-500 dark:text-gray-400">
                    This is example data for a made-up project called demo-shop. No login needed to look around.
                </p>
            </div>

            <Card>
                <div role="group" aria-label="Sample report" className="flex gap-2 px-4 sm:px-6 py-4 border-b border-gray-200 dark:border-gray-700">
                    {TABS.map(({ id, label, icon: Icon }) => (
                        <button
                            key={id}
                            type="button"
                            aria-pressed={tab === id}
                            onClick={() => setTab(id)}
                            className={`flex items-center gap-2 px-4 py-2 rounded-lg text-sm font-semibold transition-colors ${tab === id
                                ? "bg-emerald-600 text-white"
                                : "bg-gray-100 hover:bg-gray-200 text-gray-700 dark:bg-gray-700 dark:hover:bg-gray-600 dark:text-gray-200"
                                }`}
                        >
                            <Icon className="w-4 h-4" />
                            {label}
                        </button>
                    ))}
                </div>

                <CardContent>
                    {/* Both parts stay in the page, so search engines can read them. */}
                    <div hidden={tab !== "bugs"}>
                        <p className="text-sm text-gray-500 dark:text-gray-400 mb-4">
                            {SAMPLE_BUGS.length} sample findings in demo-shop. Bug scans are part of the Pro and Pro Plus plans.
                        </p>
                        <ul className="space-y-4">
                            {SAMPLE_BUGS.map((bug) => (
                                <li key={bug.file} className="rounded-xl p-4 border border-gray-200 dark:border-gray-700">
                                    <p className={`text-sm font-semibold mb-1 ${SEVERITY_TEXT[bug.severity]}`}>
                                        {bug.severity.toUpperCase()} Severity
                                    </p>
                                    <h3 className="font-semibold text-gray-900 dark:text-white mb-1">{bug.message}</h3>
                                    <p className="text-sm text-gray-500 dark:text-gray-400 break-words">
                                        <span className="font-mono">{bug.file}</span>, line {bug.line}
                                    </p>
                                    <div className="mt-3 bg-green-500/10 border-l-4 border-green-500 p-3 rounded text-sm">
                                        <p className="font-semibold text-green-700 dark:text-green-300 mb-1">Suggested fix</p>
                                        <p className="text-gray-700 dark:text-gray-200">{bug.fix}</p>
                                    </div>
                                </li>
                            ))}
                        </ul>
                    </div>

                    <div hidden={tab !== "readme"}>
                        <p className="text-sm text-gray-500 dark:text-gray-400 mb-4">
                            Sample README for demo-shop. README generation is included in the Free plan, with a usage limit.
                        </p>
                        <pre
                            tabIndex={0}
                            aria-label="Sample README"
                            className="max-h-96 overflow-y-auto rounded-lg p-4 bg-gray-900 text-gray-200 whitespace-pre-wrap break-words font-mono text-sm"
                        >
                            {SAMPLE_README}
                        </pre>
                    </div>
                </CardContent>
            </Card>

            <div className="mt-8 text-center">
                {isSignedIn ? (
                    <Link href="/repos" className="inline-flex items-center gap-2 px-6 py-3 bg-emerald-600 hover:bg-emerald-700 text-white font-semibold rounded-lg transition-colors">
                        <ScanSearch className="w-5 h-5" />
                        Open your repositories
                    </Link>
                ) : (
                    <a href="/api/auth/github/start?next=/repos" className="inline-flex items-center gap-2 px-6 py-3 bg-emerald-600 hover:bg-emerald-700 text-white font-semibold rounded-lg transition-colors">
                        <Github className="w-5 h-5" />
                        Try it on your own repository
                    </a>
                )}
            </div>
        </section>
    );
}
