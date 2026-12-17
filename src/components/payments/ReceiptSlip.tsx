import type { ReactNode } from "react";
import { dirOf, type Locale } from "@/i18n/config";
import { fill } from "@/i18n/fill";
import type { Dictionary } from "@/i18n/get-dictionary";
import { interpolate } from "@/i18n/interpolate";
import { localName } from "@/i18n/local-name";
import { formatMoneyPiasters } from "@/lib/money";
import type { ReceiptView } from "@/server/payments/receipts";
import { cairoDateTime, chargeLabelText } from "./labels";

// The 80 mm receipt slip (spec 2026-12-14-payments-design §5.6): 72 mm of black text on white,
// no backgrounds, in the page's language and direction. It renders on the server for the print
// route and reads no context, so it can sit outside the admin's dictionary provider. A
// cancelled receipt prints «ملغي» across it, with the reason and who cancelled.

export type ReceiptStrings = Dictionary["client"]["payments"]["receipt"];

function Row({ label, children, strong = false }: { label: ReactNode; children: ReactNode; strong?: boolean }) {
  return (
    <div className={`flex items-baseline justify-between gap-2 ${strong ? "font-black" : ""}`}>
      <dt className="min-w-0">{label}</dt>
      <dd className="shrink-0 text-end tabular-nums">{children}</dd>
    </div>
  );
}

export function ReceiptSlip({
  receipt: r,
  locale,
  t,
  centreName,
}: {
  receipt: ReceiptView;
  locale: Locale;
  t: ReceiptStrings;
  centreName: string;
}) {
  const money = (p: number) => <bdi>{formatMoneyPiasters(p, locale)}</bdi>;
  const taken = cairoDateTime(r.receivedAt, locale);
  const branch = localName({ name: r.branchName, nameEn: r.branchNameEn }, locale);

  return (
    <article
      dir={dirOf(locale)}
      lang={locale}
      className="relative mx-auto flex w-[72mm] flex-col gap-2 bg-white py-2 text-[12px] leading-snug text-black"
    >
      {r.voided && (
        <div aria-hidden className="pointer-events-none absolute inset-0 flex items-center justify-center overflow-hidden">
          <span className="-rotate-30 border-4 border-black px-3 text-5xl font-black opacity-50">{t.voided}</span>
        </div>
      )}

      <header className="flex flex-col items-center gap-0.5 border-b border-dashed border-black pb-2 text-center">
        <p className="text-[15px] font-black">{centreName}</p>
        <p className="font-bold">
          <bdi>{branch}</bdi>
        </p>
        {r.branchPhones.length > 0 && (
          <p className="flex flex-wrap justify-center gap-x-2">
            {r.branchPhones.map((p) => (
              <bdi key={p} dir="ltr">
                {p}
              </bdi>
            ))}
          </p>
        )}
      </header>

      <h1 className="text-center text-[14px] font-black">{interpolate(t.title, { no: r.receiptNo })}</h1>

      <dl className="flex flex-col gap-0.5">
        <Row label={t.date}>
          {taken.date} · <bdi dir="ltr">{taken.time}</bdi>
        </Row>
        <Row label={t.student}>
          <bdi>{r.student.name}</bdi>
        </Row>
        <div className="text-end">
          <bdi dir="ltr">{r.student.code}</bdi>
        </div>
      </dl>

      <dl className="flex flex-col gap-1 border-y border-dashed border-black py-2">
        {r.lines.map((l, i) => (
          <Row key={i} label={<bdi>{chargeLabelText(l.label, locale)}</bdi>}>
            {money(l.amount)}
          </Row>
        ))}
        {r.toCredit > 0 && <Row label={t.credit}>{money(r.toCredit)}</Row>}
        <Row label={t.total} strong>
          {money(r.amount)}
        </Row>
      </dl>

      <dl className="flex flex-col gap-0.5">
        <Row label={t.owesAfter}>{money(r.owesAfter)}</Row>
        <Row label={t.creditAfter}>{money(r.creditAfter)}</Row>
        {r.receivedBy && (
          <Row label={t.receivedBy}>
            <bdi>{r.receivedBy}</bdi>
          </Row>
        )}
      </dl>

      {r.note && (
        <p className="border-t border-dashed border-black pt-2">
          {t.note}: <bdi>{r.note}</bdi>
        </p>
      )}

      {r.voided && (
        <section className="flex flex-col gap-0.5 border-2 border-black p-2">
          <p className="text-[14px] font-black">{t.voided}</p>
          <p>{fill(t.voidReason, { reason: <bdi>{r.voided.reason}</bdi> })}</p>
          <p>
            {r.voided.by && <>{fill(t.voidedBy, { name: <bdi>{r.voided.by}</bdi> })} · </>}
            {cairoDateTime(r.voided.at, locale).date} ·{" "}
            <bdi dir="ltr">{cairoDateTime(r.voided.at, locale).time}</bdi>
          </p>
        </section>
      )}
    </article>
  );
}
