import type { Locale } from "@/i18n/config";
import type { Dictionary } from "@/i18n/get-dictionary";
import { formatList } from "@/i18n/format";
import { localName } from "@/i18n/local-name";
import { sitePhotoUrl } from "@/lib/site-photo-url";

type Named = { name: string; nameEn: string | null };

/**
 * The fields of a teacher this grid reads. `SiteTeacher` (from `@/server/site/types`) fits
 * it; it is spelled out here because components under `site/` import nothing from
 * `@/server`, and so that nothing else on a row (a phone, say) can ever reach the page.
 */
export type TeacherGridItem = Named & {
  id: string;
  branchId: string;
  bio: string | null;
  bioEn: string | null;
  photoVersion: number | null;
  subjects: (Named & { id: string })[];
};

export type TeacherGridBranch = Named & { id: string };

/** The chosen filters; `SiteFilters` fits it. */
export type TeacherGridFilters = { branch: { id: string } | null; subjectId: string | null };

/** The distinct subjects taught by one branch's teachers, sorted by the name shown in `locale`. */
export function branchSubjects(
  teachers: TeacherGridItem[],
  branchId: string,
  locale: Locale,
): (Named & { id: string })[] {
  const byId = new Map<string, Named & { id: string }>();
  for (const t of teachers) {
    if (t.branchId !== branchId) continue;
    for (const s of t.subjects) if (!byId.has(s.id)) byId.set(s.id, s);
  }
  return [...byId.values()].sort((a, b) =>
    localName(a, locale).localeCompare(localName(b, locale), locale),
  );
}

/** In English the trimmed `bioEn` when filled, otherwise the Arabic `bio`. */
function localBio(t: TeacherGridItem, locale: Locale): string | null {
  if (locale === "en") {
    const en = t.bioEn?.trim();
    if (en) return en;
  }
  return t.bio?.trim() || null;
}

// Photo and placeholder share one frame: a tall arch, like a portrait in a niche.
const FRAME =
  "aspect-[4/5] w-full overflow-hidden rounded-t-full rounded-b-2xl ring-1 ring-brown-500/20 dark:ring-cream/15";

function TeacherCard({
  teacher,
  locale,
  t,
}: {
  teacher: TeacherGridItem;
  locale: Locale;
  t: Dictionary["site"]["teachers"];
}) {
  const name = localName(teacher, locale);
  const photo = sitePhotoUrl(teacher);
  const bio = localBio(teacher, locale);
  const subjects = formatList(
    teacher.subjects.map((s) => localName(s, locale)),
    locale,
  );

  return (
    <li className="flex flex-col">
      {photo ? (
        // A plain <img>: the photo route sets its own caching, so next/image is skipped.
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={photo}
          alt={name}
          width={320}
          height={400}
          loading="lazy"
          decoding="async"
          className={`${FRAME} bg-brand-50 object-cover dark:bg-[#2A1A10]`}
        />
      ) : (
        <div
          role="img"
          aria-label={t.noPhoto}
          className={`${FRAME} flex items-center justify-center bg-[radial-gradient(ellipse_80%_70%_at_50%_35%,#FFEBCF,#FFF7EB_70%)] dark:bg-[radial-gradient(ellipse_80%_70%_at_50%_35%,#3A2414,#24150C_70%)]`}
        >
          <span
            aria-hidden
            className="font-(family-name:--font-aref-ruqaa) text-[clamp(64px,9vw,104px)] leading-none font-bold text-brown-500 dark:text-brand-300"
          >
            {Array.from(name.trim())[0]}
          </span>
        </div>
      )}
      <h3 className="mt-4 font-(family-name:--font-aref-ruqaa) text-[1.6rem] leading-tight font-bold text-espresso dark:text-cream">
        <span dir="auto">{name}</span>
      </h3>
      {subjects ? (
        <p className="mt-1.5 text-sm leading-6 font-bold text-brown-500 dark:text-brand-300">
          <span dir="auto">{subjects}</span>
        </p>
      ) : null}
      {bio ? (
        <p className="mt-2 text-[0.95rem] leading-7 text-[#6B4A33] dark:text-cream/70">
          <span dir="auto">{bio}</span>
        </p>
      ) : null}
    </li>
  );
}

/**
 * The public teachers: with a branch chosen, that branch's teachers (narrowed to one
 * subject when one is chosen); otherwise every branch's teachers under its name. Each
 * card shows the photo (or the name's first letter), the name, the subjects and the
 * short line. Presentation only: only the fields named above are ever read.
 */
export function TeacherGrid({
  teachers,
  branches,
  filters,
  locale,
  t,
}: {
  teachers: TeacherGridItem[];
  branches: TeacherGridBranch[];
  filters: TeacherGridFilters;
  locale: Locale;
  t: Dictionary["site"]["teachers"];
}) {
  const chosen = filters.branch;
  const groups = branches
    .filter((b) => !chosen || b.id === chosen.id)
    .map((b) => ({
      branch: b,
      teachers: teachers.filter(
        (x) =>
          x.branchId === b.id &&
          (!chosen || !filters.subjectId || x.subjects.some((s) => s.id === filters.subjectId)),
      ),
    }))
    .filter((g) => g.teachers.length > 0);

  if (groups.length === 0) {
    return (
      <p className="rounded-2xl border border-dashed border-brown-500/30 px-6 py-10 text-center text-base leading-8 text-[#6B4A33] dark:border-cream/20 dark:text-cream/70">
        {t.empty}
      </p>
    );
  }

  return (
    <div className="flex flex-col gap-16">
      {groups.map(({ branch, teachers: list }) => {
        const headingId = `teachers-${branch.id}`;
        return (
          <section key={branch.id} aria-labelledby={headingId}>
            <h2
              id={headingId}
              className="mb-8 border-b border-brown-500/20 pb-3 font-(family-name:--font-aref-ruqaa) text-[clamp(30px,3.6vw,42px)] leading-tight font-bold dark:border-cream/15"
            >
              <span dir="auto">{localName(branch, locale)}</span>
            </h2>
            <ul className="grid grid-cols-2 gap-x-5 gap-y-12 sm:grid-cols-3 sm:gap-x-8 lg:grid-cols-4">
              {list.map((teacher) => (
                <TeacherCard key={teacher.id} teacher={teacher} locale={locale} t={t} />
              ))}
            </ul>
          </section>
        );
      })}
    </div>
  );
}
