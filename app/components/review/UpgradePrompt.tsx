import Link from "next/link";
import { PLAN_PERIOD_DAYS, formatPrice } from "@/app/lib/plans";
import { primary, secondary } from "./ui";

/** Shown where a paid step begins. Says what the person gets, what it costs, and comes back to the same place. */
export default function UpgradePrompt({ benefit, returnTo, onClose }: { benefit: string; returnTo: string; onClose?: () => void }) {
    return (
        <section aria-label="Upgrade to Pro" className="rounded-lg border border-emerald-300 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/30 p-4 space-y-3">
            <p className="text-sm text-gray-900 dark:text-white">
                <strong>{benefit} with Pro · {formatPrice("pro")} for {PLAN_PERIOD_DAYS} days.</strong> One payment. No auto-renewal. You come back to this page, and nothing is published for you.
            </p>
            <div className="flex flex-wrap gap-3">
                <Link href={`/pricing?plan=pro&next=${encodeURIComponent(returnTo)}`} className={primary}>Get Pro</Link>
                {onClose && <button onClick={onClose} className={secondary}>Not now</button>}
            </div>
        </section>
    );
}
