import type { Metadata } from "next";
import Layout from "@/app/components/Layout";
import { buildSample } from "@/app/lib/demo/sample";
import { pageMetadata } from "@/app/lib/seo";
import SampleReview from "./SampleReview";

export const metadata: Metadata = pageMetadata({
    title: "Sample code review",
    path: "/demo",
    description: "Follow one real JavaScript bug from the commit that caused it to a checked one-line fix. Takes about a minute, no sign-in.",
});

export default function DemoPage() {
    return <Layout><SampleReview sample={buildSample()} /></Layout>;
}
