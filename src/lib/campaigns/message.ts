/** A campaign message: 1 to 4,000 characters, with an optional name placeholder. */
export const MESSAGE_MAX = 4000;

/** "الاسم" (the name) as code points: no Arabic text outside the dictionaries. */
const ARABIC_THE_NAME = String.fromCharCode(0x0627, 0x0644, 0x0627, 0x0633, 0x0645);

/** "تجربة" (test) as code points: the name a test message is personalized with. */
export const TEST_NAME = String.fromCharCode(0x062a, 0x062c, 0x0631, 0x0628, 0x0629);

/** The placeholder the «حط الاسم» button inserts, in the page's language. Both work in either. */
export const NAME_TOKENS = { ar: `{${ARABIC_THE_NAME}}`, en: "{name}" } as const;

/** `{الاسم}` or `{name}` (any case, spaces inside the braces allowed), with the spaces around it. */
const TOKEN = new RegExp(`([ \\t]*)\\{\\s*(?:${ARABIC_THE_NAME}|name)\\s*\\}([ \\t]*)`, "giu");

/** Whether the message has a name placeholder. */
export function hasNamePlaceholder(message: string): boolean {
  TOKEN.lastIndex = 0;
  const found = TOKEN.test(message);
  TOKEN.lastIndex = 0;
  return found;
}

/**
 * The message for one recipient: each placeholder becomes the name. With no name, the
 * placeholder goes, and so does the space it leaves doubled ("Hi {name}, welcome" → "Hi, welcome").
 */
export function personalize(message: string, name: string | null): string {
  const n = name?.trim() ?? "";
  return message.replace(TOKEN, (_m, before: string, after: string) => {
    if (n) return `${before}${n}${after}`;
    return before && after ? " " : "";
  });
}
