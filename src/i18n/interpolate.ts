// First strong isolate and pop directional isolate (U+2068, U+2069), built from code points.
const FSI = String.fromCharCode(0x2068);
const PDI = String.fromCharCode(0x2069);

/**
 * Text isolated for direction (FSI…PDI), for plain-text places where `<bdi>` can't go,
 * such as toasts: an ID like `M-000123` or an Arabic name can't reorder its neighbours.
 */
export function isolate(text: string): string {
  return `${FSI}${text}${PDI}`;
}

/** Replaces `{name}` tokens; unknown tokens are left as they are. */
export function interpolate(template: string, vars: Record<string, string | number>): string {
  return template.replace(/\{(\w+)\}/g, (token, name: string) =>
    Object.hasOwn(vars, name) ? String(vars[name]) : token,
  );
}
