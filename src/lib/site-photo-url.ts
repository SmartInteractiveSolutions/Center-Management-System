/** URL of a website-visible teacher's public photo, or null when they have no photo. Pure: safe in render tests. */
export function sitePhotoUrl(t: { id: string; photoVersion: number | null }): string | null {
  return t.photoVersion === null ? null : `/api/site/teacher-photos/${t.id}?v=${t.photoVersion}`;
}
