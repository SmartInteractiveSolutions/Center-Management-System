import { z } from "zod";
import { ValidationError, type ErrorPayload } from "@/lib/errors";
import { parseMoneyToPiasters } from "@/lib/money";
import { parseInput } from "../validate";
import { optionalPhone, parseParentChoice, type ParentChoice } from "./parents";

// The student form (spec §6, §8.1): what registration and editing accept, and how the
// «طالب جديد» form's FormData maps onto it. Field errors use the form's own field names.

export const STUDENT_TEXT_MAX = { fullName: 80, school: 80, address: 160, notes: 500 } as const;

const optionalText = (max: number) =>
  z
    .string("invalid")
    .trim()
    .max(max, "tooLong")
    .optional()
    .nullable()
    .transform((v) => (v ? v : null));

/** The student's own fields, shared by registration and editing. `parent` is parsed on its own. */
const studentFields = {
  fullName: z.string("required").trim().min(1, "required").max(STUDENT_TEXT_MAX.fullName, "tooLong"),
  levelId: z.string("required").min(1, "required"),
  parent: z.unknown(),
  gender: z.preprocess(
    (v) => (v === "" ? null : v),
    z.enum(["male", "female"], "invalid").optional().nullable(),
  ),
  phone: optionalPhone,
  school: optionalText(STUDENT_TEXT_MAX.school),
  address: optionalText(STUDENT_TEXT_MAX.address),
  notes: optionalText(STUDENT_TEXT_MAX.notes),
};

/** Piasters, a whole number ≥ 0; null or absent means the group's fee. */
const feeOverride = z
  .number("invalidAmount")
  .int("invalidAmount")
  .min(0, "invalidAmount")
  .max(999_999_999, "invalidAmount")
  .optional()
  .nullable()
  .transform((v) => v ?? null);

const updateSchema = z.object(studentFields);
const registerSchema = z.object({
  ...studentFields,
  code: z.string("required").min(1, "required"),
  groups: z
    .array(z.object({ groupId: z.string("invalid"), monthlyFeeOverride: feeOverride }), "invalid")
    .optional()
    .transform((gs) => {
      // One enrolment per group: a repeated group keeps its last fee.
      const byId = new Map<string, number | null>();
      for (const g of gs ?? []) byId.set(g.groupId, g.monthlyFeeOverride);
      return [...byId].map(([groupId, monthlyFeeOverride]) => ({ groupId, monthlyFeeOverride }));
    }),
});

/** Parses the student fields and the parent choice together, so the form gets every field's error at once. */
function parseStudentForm<T>(schema: z.ZodType<T>, input: unknown): { data: T; parent: ParentChoice } {
  const errors: Record<string, ErrorPayload> = {};
  let data: T | undefined;
  let parent: ParentChoice | undefined;
  try {
    data = parseInput(schema, input, { maxLengths: STUDENT_TEXT_MAX });
  } catch (err) {
    if (!(err instanceof ValidationError)) throw err;
    Object.assign(errors, err.fieldErrors);
  }
  try {
    parent = parseParentChoice(typeof input === "object" && input !== null ? (input as { parent?: unknown }).parent : undefined);
  } catch (err) {
    if (!(err instanceof ValidationError)) throw err;
    Object.assign(errors, err.fieldErrors);
  }
  if (data === undefined || parent === undefined) throw new ValidationError("invalid", errors);
  return { data, parent };
}

/** A text field of a form, or undefined when it is missing or not text. */
function formText(form: FormData, name: string): string | undefined {
  const v = form.get(name);
  return typeof v === "string" ? v : undefined;
}

/**
 * The student form's fields as `updateStudent` takes them. Field names: `fullName`, `levelId`,
 * `gender` (`male` | `female` | empty), `phone`, `school`, `address`, `notes`, and the parent as
 * `parentMode` (`link` | `new`) with `parentId` (link) or `parentName`, `parentPhone`,
 * `parentPhone2` (new). Field errors come back under these same names.
 */
export function studentInputFromForm(form: FormData) {
  const mode = formText(form, "parentMode");
  const parent =
    mode === "link"
      ? { mode, parentId: formText(form, "parentId") }
      : mode === "new"
        ? {
            mode,
            name: formText(form, "parentName"),
            phone: formText(form, "parentPhone"),
            phone2: formText(form, "parentPhone2"),
          }
        : { mode };
  return {
    fullName: formText(form, "fullName"),
    levelId: formText(form, "levelId"),
    parent,
    gender: formText(form, "gender"),
    phone: formText(form, "phone"),
    school: formText(form, "school"),
    address: formText(form, "address"),
    notes: formText(form, "notes"),
  };
}

/**
 * The «طالب جديد» form as `registerStudent` takes it: `studentInputFromForm`'s fields plus
 * `code` and the groups as repeated `groupId` values, each with an optional fee override in
 * pounds under `fee:<groupId>` (empty: the group's fee). A fee that isn't money becomes NaN,
 * which the service refuses as `invalidAmount` on `groups`.
 */
export function registerInputFromForm(form: FormData) {
  const groupIds = form.getAll("groupId").filter((v): v is string => typeof v === "string");
  return {
    code: formText(form, "code"),
    ...studentInputFromForm(form),
    groups: groupIds.map((groupId) => {
      const fee = formText(form, `fee:${groupId}`)?.trim();
      return { groupId, monthlyFeeOverride: fee ? (parseMoneyToPiasters(fee) ?? Number.NaN) : null };
    }),
  };
}

/** A registration's fields (groups deduplicated) and parent choice; every field's error at once. */
export function parseRegistration(input: unknown) {
  return parseStudentForm(registerSchema, input);
}

/** An edit's fields and parent choice; a `code` or `groups` in the input is ignored. */
export function parseStudentUpdate(input: unknown) {
  return parseStudentForm(updateSchema, input);
}
