import type { MetadataRoute } from "next";
import { isIndexableDeployment } from "@/lib/seo";
import { SITE_URL } from "@/lib/site";

/**
 * Private pages (`/results/**`, `/l/**`, `/account`) are not listed here on
 * purpose: they carry `noindex`, and a crawler blocked by robots.txt never
 * reads that tag (a blocked URL that is linked from elsewhere can still be
 * listed without a description). Only machine endpoints are closed off,
 * plus `/oauth/` (the AI-assistant connection pages, candidate): every one of
 * its URLs carries one-time request parameters and is reached only from an
 * assistant's Connect button, never from a link worth crawling.
 */
export default function robots(): MetadataRoute.Robots {
  if (!isIndexableDeployment()) {
    return { rules: { userAgent: "*", disallow: "/" } };
  }
  return {
    rules: {
      userAgent: "*",
      allow: "/",
      disallow: ["/api/", "/ingest/", "/monitoring", "/oauth/"],
    },
    sitemap: `${SITE_URL}/sitemap.xml`,
  };
}
