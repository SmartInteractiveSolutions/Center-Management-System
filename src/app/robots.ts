import type { MetadataRoute } from "next";
import { siteUrl } from "@/lib/site-url";

export default function robots(): MetadataRoute.Robots {
  return {
    rules: { userAgent: "*", allow: ["/", "/api/site/"], disallow: ["/ar/admin", "/en/admin", "/api/"] },
    sitemap: new URL("/sitemap.xml", siteUrl()).href,
  };
}
