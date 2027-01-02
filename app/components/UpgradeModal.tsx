"use client";

import React from "react";
import { X } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { PLAN_PERIOD_DAYS, formatPrice } from "@/app/lib/plans";

interface UpgradeModalProps {
    isOpen: boolean;
    onClose: () => void;
    feature?: string;
}

export default function UpgradeModal({
    isOpen,
    onClose,
    feature = "this feature",
}: UpgradeModalProps) {
    const pathname = usePathname();
    if (!isOpen) return null;

    return (
        <div role="dialog" aria-modal="true" aria-label="Upgrade Required" className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm">
            <div className="bg-gray-900 border border-gray-700 rounded-2xl p-8 max-w-md w-full mx-4 relative">
                <button
                    onClick={onClose}
                    aria-label="Close"
                    className="absolute top-4 right-4 text-gray-400 hover:text-white transition-colors"
                >
                    <X size={24} />
                </button>

                <div className="text-center">
                    <h2 className="text-3xl font-bold text-white mb-4">
                        Upgrade Required
                    </h2>
                    <p className="text-gray-300 mb-6">
                        Your plan does not include <span className="text-emerald-300 font-semibold">{feature}</span>, or you have used all of it for this month.
                    </p>

                    <div className="bg-white/10 rounded-lg p-4 mb-6">
                        <p className="text-sm text-gray-200 mb-2">Pro · {formatPrice("pro")} for {PLAN_PERIOD_DAYS} days. One payment. No auto-renewal. It includes:</p>
                        <ul className="text-left text-sm space-y-2 text-gray-300">
                            <li>✓ Unlimited repository scans</li>
                            <li>✓ Bug and security results</li>
                            <li>✓ Full scan history</li>
                            <li>✓ Fix pull requests that you check first</li>
                        </ul>
                    </div>

                    <Link href={`/pricing?next=${encodeURIComponent(pathname)}`} className="block w-full bg-emerald-700 hover:bg-emerald-800 text-white py-3 rounded-lg font-semibold transition-colors mb-3">
                        View Pricing Plans
                    </Link>

                    <button
                        onClick={onClose}
                        className="w-full bg-white/10 text-white py-2 rounded-lg hover:bg-white/20 transition-colors"
                    >
                        Not now
                    </button>
                </div>
            </div>
        </div>
    );
}
