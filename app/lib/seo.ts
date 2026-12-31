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

const FALLBACK_SITE_URL = "https://claritycode.vercel.app";

export function getSiteUrl(): string {
  const envSiteUrl =
    process.env.NEXT_PUBLIC_SITE_URL ||
    process.env.NEXT_PUBLIC_APP_URL ||
    FALLBACK_SITE_URL;

  return envSiteUrl.replace(/\/$/, "");
}
