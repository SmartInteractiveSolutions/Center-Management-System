# Saqr Educational Center — Miami Branch · Brand Kit (سنتر صقر التعليمي – فرع ميامي)

Open `index.html` to see every variant with download links.

## Folders
- `svg/` — vector masters. Use these in apps and websites.
  - `saqr-emblem.svg`: the full-color eagle emblem.
  - `saqr-emblem-mono-white.svg` / `saqr-emblem-mono-dark.svg`: one-color versions for watermarks, stamps, print and notification icons.
  - `saqr-logo-stacked-{light|dark}.svg`, `saqr-logo-horizontal-{light|dark}.svg`, `saqr-wordmark-{light|dark}.svg`: "light" goes on light backgrounds, "dark" on dark ones.
  - `saqr-app-icon.svg` (full-bleed square), `saqr-app-icon-rounded.svg`, `saqr-app-icon-foreground.svg` and `saqr-app-icon-background.svg` (Android adaptive icon layers).
  - `saqr-social-profile.svg`, `saqr-facebook-cover.svg`.
- `png/logo/`: every logo at 256 to 4000 px wide, with a transparent background.
- `png/app-icon/`: icon sizes from 16 to 1024 px, `favicon.ico`, `apple-touch-icon.png` and the Android adaptive layers at 432 px.
- `png/social/`: profile picture at 400, 1080 and 2160 px, and the Facebook cover at 820×312, 1640×624 and 3280×1248.
- `brand-tokens.css` / `brand-tokens.json`: the brand colors and font as CSS variables and JSON.

## Notes for developers
- The Arabic text in every SVG is already converted to outlines, so it renders the same everywhere without the font installed.
- The UI font is **Cairo** (Google Fonts, free OFL license). Use 900 for display text, 700 for headings and 400/600 for body text.
- Primary orange is `#F7941D`, the dark surface is `#1B0F08` and the light surface is `#FFF6EA`.
- The emblem SVG uses gradients. If a tool doesn't support them (some Android VectorDrawable converters), use the PNG or one of the mono SVGs instead.
