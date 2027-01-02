import type { Metadata } from "next";

export const siteTitle = "ClarityCode | GitHub Bug Scanner & AI README Generator";

export const siteDescription =
  "GitHub bug scanner that finds bugs, code smells and security issues in your repositories and suggests fixes. Includes an AI README generator.";

export const defaultSeoKeywords = [
  "GitHub bug scanner",
  "code smells",
  "AI README generator",
  "GitHub profile analysis",
  "GitHub repository analysis",
  "AI code review",
  "code quality analysis",
  "security vulnerability scanner",
  "bug detection",
  "code smell detection",
  "developer productivity",
  "technical debt",
  "repository insights",
];

const FALLBACK_SITE_URL = "https://gitprofileai.vercel.app";

export function getSiteUrl(): string {
  const envSiteUrl =
    process.env.NEXT_PUBLIC_SITE_URL ||
    process.env.NEXT_PUBLIC_APP_URL ||
    FALLBACK_SITE_URL;

  return envSiteUrl.replace(/\/$/, "");
}

/** Title, description, address and share text of one public page. Without this, a page would say that it is the home page. */
export function pageMetadata({ title, description, path, article }: { title: string; description: string; path: string; article?: boolean }): Metadata {
  return {
    title,
    description,
    alternates: { canonical: path },
    openGraph: { title, description, url: path, siteName: "ClarityCode", type: article ? "article" : "website", locale: "en_US", images: ["/opengraph-image"] },
    twitter: { card: "summary_large_image", title, description, images: ["/opengraph-image"] },
  };
}

/** For pages that only the signed-in person can use. */
export const privateMetadata = (title: string): Metadata => ({ title, robots: { index: false, follow: false } });
