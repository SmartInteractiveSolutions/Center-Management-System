export type SearchParamsRecord = Record<string, string | string[] | undefined>;

/** The first value of a query parameter, trimmed; empty when absent. */
export function firstParam(sp: SearchParamsRecord, name: string): string {
  const v = sp[name];
  return (Array.isArray(v) ? v[0] : v)?.trim() ?? "";
}

/** `path?…` with the values that aren't empty. */
export function withQuery(path: string, params: Record<string, string | number | null | undefined>): string {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== null && v !== undefined && v !== "") q.set(k, String(v));
  const s = q.toString();
  return s ? `${path}?${s}` : path;
}
