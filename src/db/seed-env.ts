import { z } from "zod";
import { isValidUsername, normalizeUsername } from "@/lib/roles";
import { DEMO_USERNAMES, type DeveloperSeed } from "./seed";

/**
 * Input validation for the seed CLI (`scripts/seed.ts`). Pure, so it is unit tested;
 * everything here runs BEFORE the CLI touches the database.
 */

export type SeedConfig = {
  databaseUrl: string;
  developer: DeveloperSeed;
  demo: boolean;
};

export type SeedConfigResult = { ok: true; config: SeedConfig } | { ok: false; error: string };

type Env = Record<string, string | undefined>;

/** The longest valid email address; the login form accepts the same maximum. */
const MAX_EMAIL_LENGTH = 254;

const EMAIL_HINT =
  "DEV_EMAIL must be a valid email address (the developer signs in with it). " +
  "البريد الإلكتروني للمطوّر يجب أن يكون عنوانًا صحيحًا.";

const USERNAME_HINT =
  "DEV_USERNAME must be 3–30 chars: a-z, 0-9, _ or . (not an email). " +
  "اسم المستخدم يجب أن يكون من 3 إلى 30 حرفًا: a-z و0-9 و_ و. (وليس بريدًا إلكترونيًا).";

const DEMO_HINT =
  "--demo creates demo accounts that share a public password. " +
  "Set SEED_ALLOW_DEMO=1 to confirm (never against a production database).";

/** Trimmed value, or undefined when unset, empty or whitespace-only. */
function read(env: Env, name: string): string | undefined {
  const value = env[name]?.trim();
  return value ? value : undefined;
}

function isValidEmail(email: string): boolean {
  return email.length <= MAX_EMAIL_LENGTH && z.email().safeParse(email).success;
}

export function readSeedConfig(env: Env, argv: readonly string[]): SeedConfigResult {
  const names = ["DATABASE_URL", "DEV_EMAIL", "DEV_USERNAME", "DEV_PASSWORD", "DEV_NAME"] as const;
  const values: Partial<Record<(typeof names)[number], string>> = {};
  for (const name of names) {
    const value = read(env, name);
    if (!value) return { ok: false, error: `Missing required environment variable: ${name}` };
    values[name] = value;
  }
  const { DATABASE_URL, DEV_EMAIL, DEV_USERNAME, DEV_PASSWORD, DEV_NAME } = values as Record<
    (typeof names)[number],
    string
  >;

  // Lowercased like Better Auth stores and looks up emails.
  const email = DEV_EMAIL.toLowerCase();
  if (!isValidEmail(email)) return { ok: false, error: EMAIL_HINT };
  const username = normalizeUsername(DEV_USERNAME);
  if (!isValidUsername(username)) return { ok: false, error: USERNAME_HINT };
  if (DEV_PASSWORD.length < 6) {
    return { ok: false, error: "DEV_PASSWORD must be at least 6 characters." };
  }

  const demo = argv.includes("--demo");
  if (demo && read(env, "SEED_ALLOW_DEMO") !== "1") return { ok: false, error: DEMO_HINT };

  return {
    ok: true,
    config: {
      databaseUrl: DATABASE_URL,
      developer: { email, username, password: DEV_PASSWORD, name: DEV_NAME },
      demo,
    },
  };
}

/** The loud notice the CLI prints whenever it seeds the demo accounts. */
export function demoWarning(): string {
  const bar = "!".repeat(72);
  return [
    bar,
    "WARNING: DEMO ACCOUNTS SEEDED. They all share a PUBLIC password (it is in the repo):",
    ...DEMO_USERNAMES.map((u) => `  - ${u}`),
    "Remove or ban every one of them before real use of this database.",
    "تحذير: تم إنشاء حسابات تجريبية بكلمة مرور معروفة للجميع؛ احذفها أو أوقفها قبل الاستخدام الفعلي.",
    bar,
  ].join("\n");
}
