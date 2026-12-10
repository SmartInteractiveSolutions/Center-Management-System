import { cacheLife, cacheTag, revalidateTag } from "next/cache";
import { db } from "@/db/client";
import { listSiteBranches, listSiteTeachers, listSiteTimetable } from "./queries";
import { listSocialLinks, type SocialLink } from "./social-links";
import type { SiteBranch, SiteGroup, SiteTeacher } from "./types";

/** Every cached public read carries this tag; an admin save refreshes them all. */
export const SITE_CACHE_TAG = "site";

// Hard cap: nothing is served for more than 5 minutes (expire), even if a tag invalidation missed an
// instance. An expire of 5 minutes keeps the reads in the prerender (only shorter ones become dynamic holes).
const SITE_LIFE = { stale: 300, revalidate: 60, expire: 300 };

export async function getSiteBranches(): Promise<SiteBranch[]> {
  "use cache";
  cacheLife(SITE_LIFE);
  cacheTag(SITE_CACHE_TAG);
  return listSiteBranches(db);
}

/** The centre's social links, in the owner's order (the public `/links` page). */
export async function getSiteLinks(): Promise<SocialLink[]> {
  "use cache";
  cacheLife(SITE_LIFE);
  cacheTag(SITE_CACHE_TAG);
  return listSocialLinks(db);
}

export async function getSiteTeachers(): Promise<SiteTeacher[]> {
  "use cache";
  cacheLife(SITE_LIFE);
  cacheTag(SITE_CACHE_TAG);
  return listSiteTeachers(db);
}

export async function getSiteTimetable(branchId: string): Promise<SiteGroup[]> {
  "use cache";
  cacheLife(SITE_LIFE);
  cacheTag(SITE_CACHE_TAG);
  return listSiteTimetable(db, branchId, new Date());
}

/** Marks the public reads stale after an admin save; the next visit serves the old copy while it refetches. */
export function refreshSite(): void {
  revalidateTag(SITE_CACHE_TAG, "max");
}
