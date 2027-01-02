import Link from "next/link";
import type { ReactNode } from "react";

const base = "inline-flex items-center justify-center gap-2 px-4 py-2 rounded-lg text-sm font-semibold transition-colors disabled:opacity-60 disabled:cursor-not-allowed";
export const primary = `${base} bg-emerald-700 hover:bg-emerald-800 text-white`;
export const secondary = `${base} bg-white hover:bg-gray-100 text-gray-900 border border-gray-300 dark:bg-gray-800 dark:hover:bg-gray-700 dark:text-white dark:border-gray-600`;
export const panel = "rounded-xl border border-gray-200 bg-white dark:bg-gray-800/60 dark:border-gray-700";
export const muted = "text-sm text-gray-600 dark:text-gray-400";
export const strong = "text-gray-900 dark:text-white";
export const link = "font-semibold text-emerald-700 dark:text-emerald-400 underline underline-offset-2";

const TONES = {
    info: "bg-gray-100 text-gray-800 dark:bg-gray-800 dark:text-gray-200",
    good: "bg-emerald-50 text-emerald-900 dark:bg-emerald-950/40 dark:text-emerald-200",
    warning: "bg-amber-50 text-amber-900 dark:bg-amber-950/40 dark:text-amber-200",
    error: "bg-red-50 text-red-900 dark:bg-red-950/40 dark:text-red-200",
};

/** A message, with the thing to do about it. */
export function Notice({ tone = "info", title, children, action }: { tone?: keyof typeof TONES; title?: string; children?: ReactNode; action?: ReactNode }) {
    return (
        <div role={tone === "error" ? "alert" : "status"} className={`rounded-lg px-4 py-3 text-sm flex flex-wrap items-center justify-between gap-3 ${TONES[tone]}`}>
            <div className="max-w-3xl">{title && <p className="font-semibold">{title}</p>}{children}</div>
            {action}
        </div>
    );
}

export function Tag({ children, tone = "info" }: { children: ReactNode; tone?: keyof typeof TONES }) {
    return <span className={`inline-block whitespace-nowrap rounded px-2 py-0.5 text-xs font-semibold ${TONES[tone]}`}>{children}</span>;
}

export const shortSha = (sha: string | null | undefined) => (sha ? sha.slice(0, 7) : "unknown");
export const when = (iso: string) => new Date(iso).toLocaleString(undefined, { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });
export const dayOf = (iso: string) => new Date(iso).toLocaleDateString(undefined, { day: "numeric", month: "long", year: "numeric" });
export const count = (number: number, one: string, many = `${one}s`) => `${number} ${number === 1 ? one : many}`;
export const signInUrl = (path: string) => `/api/auth/github/start?next=${encodeURIComponent(path)}`;

export function RepoHeader({ owner, repo, tab, branch }: { owner: string; repo: string; tab: "review" | "summary" | "agent"; branch?: string | null }) {
    const root = `/repos/${owner}/${repo}/review`;
    const query = branch ? `?branch=${encodeURIComponent(branch)}` : "";
    return (
        <header className="space-y-4">
            <nav aria-label="Breadcrumb" className={`flex flex-wrap gap-2 ${muted}`}>
                <Link href="/repos" className="hover:underline">Repositories</Link><span>/</span>
                <Link href={`/repos/${owner}/${repo}`} className="hover:underline break-all">{owner}/{repo}</Link>
            </nav>
            <h1 className={`text-2xl font-bold break-words ${strong}`}>{repo}</h1>
            <nav aria-label="Repository" className="flex gap-6 border-b border-gray-200 dark:border-gray-700">
                {([["review", "Changes", root], ["summary", "Client summary", `${root}/summary`], ["agent", "Agent", `${root}/agent`]] as const).map(([key, label, href]) => (
                    <Link key={key} href={href + query} aria-current={tab === key ? "page" : undefined}
                        className={`-mb-px pb-2 text-sm font-semibold border-b-2 ${tab === key ? `border-emerald-600 ${strong}` : "border-transparent text-gray-600 dark:text-gray-400 hover:text-gray-900 dark:hover:text-white"}`}>
                        {label}
                    </Link>
                ))}
            </nav>
        </header>
    );
}

export function SignIn({ next, children }: { next: string; children: ReactNode }) {
    return <div className={`${panel} p-8 text-center space-y-4`}><p className={strong}>{children}</p><a href={signInUrl(next)} className={primary}>Continue with GitHub</a></div>;
}
