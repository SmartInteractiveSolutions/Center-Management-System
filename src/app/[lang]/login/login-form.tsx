"use client";

import Image from "next/image";
import { useRouter } from "next/navigation";
import {
  useActionState,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type FormEvent,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { usePublicI18n } from "@/i18n/I18nProvider";
import { cn } from "@/lib/utils";
import { signIn, type SignInState } from "./actions";
import { centerOf, emitGlyphs } from "@/components/glyphs/glyph-events";
import { PasswordToggle } from "./password-toggle";

const initialState: SignInState = {};
const ERROR_ID = "login-error";
const CAPS_ID = "login-caps";

const noSubscribe = () => () => {};

/** False on the server and during hydration, true once mounted in the browser. */
function useMounted(): boolean {
  return useSyncExternalStore(
    noSubscribe,
    () => true,
    () => false,
  );
}

const FIELD = "relative mb-3.5";
const INPUT =
  "peer h-14 w-full rounded-none border-0 border-b-[1.5px] border-brown-500/70 bg-transparent px-0.5 pt-[21px] pb-1.5 text-base text-espresso outline-none transition-[border-color,box-shadow] focus:border-b-2 focus:border-brand-500 focus:shadow-[0_10px_18px_-14px_rgba(247,148,29,.8)] aria-invalid:border-[#C2410C] dark:border-cream/40 dark:text-cream dark:focus:border-brand-500 dark:aria-invalid:border-[#FF8A65]";
// Floating label: raised by default, resting inside the field while it is empty and unfocused.
const LABEL =
  "pointer-events-none absolute start-0.5 top-[7px] text-xs font-bold text-brown-500 transition-all duration-200 motion-reduce:transition-none peer-placeholder-shown:top-[17px] peer-placeholder-shown:text-[15px] peer-placeholder-shown:font-normal peer-placeholder-shown:text-[#7A6450] peer-focus:top-[7px] peer-focus:text-xs peer-focus:font-bold peer-focus:text-brown-500 dark:text-[#F9B35A] dark:peer-placeholder-shown:text-cream/60 dark:peer-focus:text-[#F9B35A]";

/**
 * The login card: `children` (title, subtitle, language switch) above the form.
 *
 * Works without JavaScript: the form posts to `signIn`, which redirects. Once mounted,
 * the hidden `js` field says so and the action returns `{ redirectTo }` instead; the
 * form then navigates at once and shows the welcome layer over the navigation. Errors
 * arrive as codes and are shown from this page's dictionary, so in the page's language.
 * The card shakes on every failed attempt (`attempt` changes even for a repeated error).
 */
export function LoginForm({ children }: { children?: ReactNode }) {
  const { t } = usePublicI18n();
  const router = useRouter();
  const mounted = useMounted();
  const [state, formAction, pending] = useActionState(signIn, initialState);
  const [showPassword, setShowPassword] = useState(false);
  const [capsLock, setCapsLock] = useState(false);
  // The attempt whose shake has finished; the card shakes while a newer error is shown.
  const [shaken, setShaken] = useState<number | undefined>(undefined);
  const cardRef = useRef<HTMLDivElement>(null);
  const passwordRef = useRef<HTMLInputElement>(null);

  const error = state.error;
  const shaking = Boolean(error) && state.attempt !== shaken;
  const welcoming = Boolean(state.redirectTo);

  useEffect(() => {
    if (!error) return;
    emitGlyphs({ kind: "fail", ...centerOf(cardRef.current) });
    passwordRef.current?.focus();
  }, [error, state.attempt]);

  useEffect(() => {
    const to = state.redirectTo;
    if (!to) return;
    // Navigation starts in the same tick; the animation plays over it, never before it.
    emitGlyphs({ kind: "success", ...centerOf(cardRef.current) });
    router.replace(to);
  }, [state.redirectTo, router]);

  function onType(e: FormEvent<HTMLInputElement>) {
    const native = e.nativeEvent as InputEvent;
    if (native.inputType?.startsWith("delete")) return;
    const chars = Array.from(native.data ?? "");
    emitGlyphs({
      kind: "type",
      ...centerOf(e.currentTarget),
      typed: chars[chars.length - 1] ?? "",
    });
  }

  function onCapsCheck(e: KeyboardEvent<HTMLInputElement>) {
    setCapsLock(e.getModifierState("CapsLock"));
  }

  const glyphFocus = () => emitGlyphs({ kind: "focus" });
  const glyphBlur = () => emitGlyphs({ kind: "blur" });

  const describedBy = (extra?: string) =>
    [error ? ERROR_ID : null, extra].filter(Boolean).join(" ") || undefined;

  return (
    <>
      <div
        ref={cardRef}
        onAnimationEnd={(e) => {
          if (e.target === e.currentTarget) setShaken(state.attempt);
        }}
        className={cn(
          "relative w-full max-w-[420px] rounded-[24px] border px-6 pt-[54px] pb-7 sm:px-8 md:max-w-none",
          "border-brown-500/12 bg-white/78 text-espresso shadow-[0_30px_80px_rgba(142,74,34,.2)]",
          "dark:border-cream/14 dark:bg-transparent dark:bg-[image:linear-gradient(160deg,rgba(58,34,20,.62),rgba(27,15,8,.72))] dark:text-cream dark:shadow-[0_30px_80px_rgba(0,0,0,.55)] dark:backdrop-blur-[18px]",
          shaking && "shake",
        )}
      >
        {children}

        <form action={formAction} className="flex flex-col">
          <input type="hidden" name="js" value={mounted ? "1" : ""} />

          <div className={FIELD}>
            <input
              id="identifier"
              name="identifier"
              type="text"
              inputMode="email"
              dir="ltr"
              autoComplete="username"
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              required
              maxLength={254}
              placeholder=" "
              defaultValue={state.identifier}
              aria-invalid={error === "invalid" || undefined}
              aria-describedby={describedBy()}
              onInput={onType}
              onFocus={glyphFocus}
              onBlur={glyphBlur}
              className={cn(INPUT, "text-start")}
            />
            <label htmlFor="identifier" className={LABEL}>
              {t.login.identifier}
            </label>
          </div>

          <div className={FIELD}>
            <input
              ref={passwordRef}
              id="password"
              name="password"
              type={showPassword ? "text" : "password"}
              autoComplete="current-password"
              required
              placeholder=" "
              aria-invalid={error === "invalid" || undefined}
              aria-describedby={describedBy(capsLock ? CAPS_ID : undefined)}
              onInput={onType}
              onFocus={glyphFocus}
              onBlur={glyphBlur}
              onKeyDown={onCapsCheck}
              onKeyUp={onCapsCheck}
              className={cn(INPUT, "pe-[52px]")}
            />
            <label htmlFor="password" className={LABEL}>
              {t.login.password}
            </label>
            {/* Only useful with JavaScript, so it appears once mounted. */}
            {mounted ? (
              <PasswordToggle
                shown={showPassword}
                label={t.login.showPassword}
                onToggle={() => {
                  setShowPassword((v) => !v);
                  passwordRef.current?.focus();
                }}
              />
            ) : null}
          </div>

          {/* Always present (so it is announced), empty while Caps Lock is off. */}
          <p
            id={CAPS_ID}
            aria-live="polite"
            className="text-[13px] font-bold text-brown-500 dark:text-[#F9B35A]"
          >
            {capsLock ? <span className="-mt-1.5 mb-3 block">{t.login.capsLock}</span> : null}
          </p>

          {error ? (
            <p
              key={state.attempt}
              id={ERROR_ID}
              role="alert"
              className="mb-3 rounded-xl bg-[#FDEDE4] px-3 py-2.5 text-sm font-bold text-[#C2410C] dark:bg-[#FF8A65]/12 dark:text-[#FFB199]"
            >
              {t.login.errors[error]}
            </p>
          ) : null}

          <button
            type="submit"
            disabled={pending || welcoming}
            aria-busy={pending || undefined}
            className={cn(
              "relative mt-1.5 h-[54px] w-full overflow-hidden rounded-[14px] bg-brand-500 text-[17px] font-black text-espresso outline-none",
              "shadow-[0_10px_28px_rgba(247,148,29,.28)] transition-[transform,box-shadow] duration-150 hover:shadow-[0_14px_36px_rgba(247,148,29,.42)] active:scale-[.985] focus-visible:ring-3 focus-visible:ring-ring/60 focus-visible:ring-offset-2 focus-visible:ring-offset-cream dark:focus-visible:ring-offset-espresso",
              "before:absolute before:inset-0 before:-translate-x-[120%] before:bg-[linear-gradient(100deg,transparent_30%,rgba(255,255,255,.45)_50%,transparent_70%)] hover:before:translate-x-[120%] hover:before:transition-transform hover:before:duration-800 motion-reduce:before:hidden",
              "disabled:cursor-default disabled:opacity-90",
            )}
          >
            {pending ? (
              <>
                <span
                  aria-hidden
                  className="inline-block size-[22px] animate-spin rounded-full border-3 border-espresso/20 border-t-espresso align-middle"
                />
                <span className="sr-only">{t.login.submitting}</span>
              </>
            ) : (
              <span className="relative">{t.login.submit}</span>
            )}
          </button>
        </form>

        {/* A plain disclosure, so it works without JavaScript too. */}
        <details className="group mt-4 text-center">
          <summary className="mx-auto w-fit cursor-pointer list-none rounded-md text-sm font-bold text-brown-500 underline underline-offset-4 outline-none focus-visible:ring-3 focus-visible:ring-ring/60 dark:text-[#F9B35A] [&::-webkit-details-marker]:hidden">
            {t.login.forgot}
          </summary>
          <p className="mt-3 rounded-xl bg-[#F6EDE1] px-3.5 py-3 text-sm leading-[1.7] text-espresso dark:bg-cream/6 dark:text-cream">
            {t.login.forgotNote}
          </p>
        </details>
      </div>

      {welcoming ? <Welcome title={t.login.welcome} note={t.login.opening} /> : null}
    </>
  );
}

/** Covers the page from a successful sign-in until the next route replaces it. */
function Welcome({ title, note }: { title: string; note: string }) {
  return (
    <div
      role="status"
      className="fixed inset-0 z-30 grid place-items-center bg-cream text-espresso motion-safe:animate-in motion-safe:fade-in motion-safe:duration-600 dark:bg-espresso dark:text-cream"
    >
      <div className="flex flex-col items-center text-center">
        <Image
          src="/brand/saqr-emblem.svg"
          alt=""
          width={120}
          height={84}
          className="mb-3.5 h-auto w-[120px] dark:hidden"
        />
        <Image
          src="/brand/saqr-emblem-mono-white.svg"
          alt=""
          width={120}
          height={84}
          className="mb-3.5 hidden h-auto w-[120px] dark:block"
        />
        <b className="block text-[34px] font-black">{title}</b>
        <span className="text-[#7A6450] dark:text-[#BFA68A]">{note}</span>
      </div>
    </div>
  );
}
