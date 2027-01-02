import type { Metadata } from "next";
import JsonLd from "@/app/components/JsonLd";
import { PLAN_NAMES, PLAN_PERIOD_DAYS, PLAN_PRICES, type PlanKey } from "@/app/lib/plans";
import { getSiteUrl, pageMetadata, siteDescription } from "@/app/lib/seo";

export const metadata: Metadata = pageMetadata({
  title: "Pricing",
  path: "/pricing",
  description: `Free code smell scans and README generation. Pro adds bug and security results and fix pull requests for $${PLAN_PRICES.pro} per ${PLAN_PERIOD_DAYS} days. No auto-renewal.`,
});

export default function PricingLayout({ children }: { children: React.ReactNode }) {
  const url = `${getSiteUrl()}/pricing`;
  return (
    <>
      <JsonLd data={{
        "@context": "https://schema.org", "@type": "SoftwareApplication", name: "ClarityCode", description: siteDescription, url: getSiteUrl(),
        applicationCategory: "DeveloperApplication", operatingSystem: "Web",
        offers: (Object.keys(PLAN_PRICES) as PlanKey[]).map((key) => ({ "@type": "Offer", name: PLAN_NAMES[key], price: PLAN_PRICES[key], priceCurrency: "USD", url })),
      }} />
      {children}
    </>
  );
}
