import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { PasswordToggle } from "@/app/[lang]/login/password-toggle";
import ar from "@/i18n/dictionaries/ar.json";
import en from "@/i18n/dictionaries/en.json";

const render = (shown: boolean, label: string) =>
  renderToStaticMarkup(createElement(PasswordToggle, { shown, label, onToggle: () => {} }));

describe("PasswordToggle (Ruling R8)", () => {
  it("keeps one fixed label and reports the state through aria-pressed only", () => {
    const label = en.client.login.showPassword;
    const hidden = render(false, label);
    const shown = render(true, label);
    expect(hidden).toContain(`aria-label="${label}"`);
    expect(shown).toContain(`aria-label="${label}"`);
    expect(hidden).toContain('aria-pressed="false"');
    expect(shown).toContain('aria-pressed="true"');
    expect(shown).toContain('aria-controls="password"');
    expect(shown).toContain('type="button"');
  });

  it("has no separate hide-password text in either dictionary", () => {
    expect("hidePassword" in ar.client.login).toBe(false);
    expect("hidePassword" in en.client.login).toBe(false);
  });
});
