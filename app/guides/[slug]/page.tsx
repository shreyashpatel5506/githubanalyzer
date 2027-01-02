import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import JsonLd from "@/app/components/JsonLd";
import Layout from "@/app/components/Layout";
import { link, muted, panel, primary, strong } from "@/app/components/review/ui";
import { GUIDES, findGuide } from "@/app/lib/guides";
import { getSiteUrl, pageMetadata } from "@/app/lib/seo";

type Props = { params: Promise<{ slug: string }> };

export const dynamicParams = false;
export const generateStaticParams = () => GUIDES.map(({ slug }) => ({ slug }));

export async function generateMetadata({ params }: Props): Promise<Metadata> {
    const guide = findGuide((await params).slug);
    return guide ? pageMetadata({ title: guide.title, description: guide.description, path: `/guides/${guide.slug}`, article: true }) : {};
}

export default async function GuidePage({ params }: Props) {
    const guide = findGuide((await params).slug);
    if (!guide) notFound();
    const site = getSiteUrl();
    const url = `${site}/guides/${guide.slug}`;
    const text = "leading-7 text-gray-700 dark:text-gray-300";
    return (
        <Layout>
            <JsonLd data={{
                "@context": "https://schema.org", "@graph": [
                    { "@type": "TechArticle", headline: guide.title, description: guide.description, url, dateModified: guide.updated, datePublished: guide.updated, image: `${site}/opengraph-image`, author: { "@type": "Organization", name: "ClarityCode", url: site }, publisher: { "@type": "Organization", name: "ClarityCode", url: site } },
                    { "@type": "BreadcrumbList", itemListElement: [{ "@type": "ListItem", position: 1, name: "Guides", item: `${site}/guides` }, { "@type": "ListItem", position: 2, name: guide.title, item: url }] },
                ],
            }} />
            <article className="max-w-3xl mx-auto px-4 py-10 space-y-8">
                <header className="space-y-4">
                    <nav aria-label="Breadcrumb" className={muted}><Link href="/guides" className={link}>Guides</Link></nav>
                    <h1 className={`text-3xl font-bold break-words ${strong}`}>{guide.title}</h1>
                    <p className={`text-lg leading-8 ${strong}`}>{guide.answer}</p>
                    <p className={muted}>Updated <time dateTime={guide.updated}>{new Intl.DateTimeFormat("en", { dateStyle: "long", timeZone: "UTC" }).format(new Date(guide.updated))}</time></p>
                </header>
                {guide.sections.map((section) => (
                    <section key={section.heading} className="space-y-3">
                        <h2 className={`text-xl font-bold ${strong}`}>{section.heading}</h2>
                        {section.text.map((part) => <p key={part} className={text}>{part}</p>)}
                        {section.list && <ul className={`list-disc pl-6 space-y-1 ${text}`}>{section.list.map((item) => <li key={item}>{item}</li>)}</ul>}
                        {section.code && <pre tabIndex={0} aria-label={`Example: ${section.heading}`} className="overflow-x-auto rounded-lg bg-gray-900 p-4 font-mono text-sm leading-6 text-gray-100"><code>{section.code}</code></pre>}
                    </section>
                ))}
                <aside className={`${panel} p-5 space-y-3`}>
                    <h2 className={`font-bold ${strong}`}>See a bug found and fixed, step by step</h2>
                    <p className={muted}>The sample review takes about a minute and needs no account.</p>
                    <Link href="/demo" className={primary}>Try a sample review</Link>
                </aside>
                <nav aria-label="More guides" className="space-y-2">
                    <h2 className={`font-bold ${strong}`}>More guides</h2>
                    <ul className="space-y-1">{GUIDES.filter(({ slug }) => slug !== guide.slug).map((other) => <li key={other.slug}><Link href={`/guides/${other.slug}`} className={link}>{other.title}</Link></li>)}</ul>
                </nav>
            </article>
        </Layout>
    );
}
