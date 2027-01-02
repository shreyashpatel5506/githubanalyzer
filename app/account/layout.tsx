import type { Metadata } from "next";
import { privateMetadata } from "@/app/lib/seo";

export const metadata: Metadata = privateMetadata("Plan & settings");

export default function AccountLayout({ children }: { children: React.ReactNode }) {
  return children;
}
