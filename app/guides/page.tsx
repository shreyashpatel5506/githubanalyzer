import type { Metadata } from "next";
import Link from "next/link";
import Layout from "@/app/components/Layout";
import { muted, panel, strong } from "@/app/components/review/ui";
import { GUIDES } from "@/app/lib/guides";
import { pageMetadata } from "@/app/lib/seo";

export const metadata: Metadata = pageMetadata({
    title: "JavaScript bug guides", path: "/guides",
    description: "Short, free guides to common JavaScript and TypeScript bugs: why they happen, the smallest fix, and a test that finds them.",
});

export default function GuidesPage() {
    return (
        <Layout>
            <div className="max-w-3xl mx-auto px-4 py-10 space-y-6">
                <header className="space-y-2">
                    <h1 className={`text-3xl font-bold ${strong}`}>Guides to common JavaScript bugs</h1>
                    <p className={muted}>Why each bug happens, the smallest fix, and a test that finds it. Free, without an account.</p>
                </header>
                <ul className="space-y-3">
                    {GUIDES.map((guide) => (
                        <li key={guide.slug} className={`${panel} p-5 space-y-1`}>
                            <h2 className="font-semibold"><Link href={`/guides/${guide.slug}`} className={`hover:underline ${strong}`}>{guide.title}</Link></h2>
                            <p className={muted}>{guide.description}</p>
                        </li>
                    ))}
                </ul>
            </div>
        </Layout>
    );
}
