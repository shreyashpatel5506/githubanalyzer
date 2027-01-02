import type { Metadata } from "next";
import { privateMetadata } from "@/app/lib/seo";

export const metadata: Metadata = privateMetadata("Reviews");

export default function ReviewsLayout({ children }: { children: React.ReactNode }) {
  return children;
}
