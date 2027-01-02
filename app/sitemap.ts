import type { MetadataRoute } from "next";
import { GUIDES } from "@/app/lib/guides";
import { getSiteUrl } from "@/app/lib/seo";

/** Change a date only when the text of that page changes. Search engines ignore dates that are always new. */
const PAGES = [["/", "2027-01-02"], ["/demo", "2027-01-02"], ["/guides", "2027-01-02"], ["/pricing", "2027-01-02"], ["/plans", "2027-01-02"]];

export default function sitemap(): MetadataRoute.Sitemap {
  return [...PAGES, ...GUIDES.map(({ slug, updated }) => [`/guides/${slug}`, updated])].map(([path, lastModified]) => ({ url: `${getSiteUrl()}${path}`, lastModified }));
}
