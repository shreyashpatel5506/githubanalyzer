import type { Metadata } from "next";
import { pageMetadata } from "@/app/lib/seo";

export const metadata: Metadata = pageMetadata({
  title: "Compare plans",
  path: "/plans",
  description: "Compare the Free, Pro and Pro Plus plans of ClarityCode: repository scans, bug and security results, fix pull requests and README generation.",
});

export default function PlansLayout({ children }: { children: React.ReactNode }) {
  return children;
}
