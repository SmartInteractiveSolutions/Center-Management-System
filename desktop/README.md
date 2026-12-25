# سنتر صقر — Windows desktop app

A small Electron shell that opens the Saqr platform (`<address>/ar/admin`) in its own window,
with no browser tabs or address bar. It shares no code with the Next app.

## Build

```sh
cd desktop
npm install            # if it fails with EALLOWSCRIPTS: npm install --ignore-scripts
                       # then: node node_modules/electron/install.js
npm test               # node:test unit tests (also: node --test desktop/test from the repo root)
npm start              # run it from source
npm run dist           # build the installer
```

The installer ends up in `desktop/dist/SaqrCenter-Setup-<version>.exe` (the `dist` folder is
gitignored). It installs per user by default, lets you pick the folder, and adds a desktop shortcut.

`assets/icon.ico` is generated from `brand-kit/png/app-icon/icon-rounded-512.png` by
`npm run icon`; run it again only if the brand icon changes.

## First install: SmartScreen

The installer is not code-signed, so on first install Windows SmartScreen shows
"Windows protected your PC". Click **More info**, then **Run anyway**. This only happens once per
installer file.

## Settings (Ctrl+Shift+S)

Press **Ctrl+Shift+S** in the app to open the settings window:

- **Address**: the platform's address. It defaults to `https://saqr-educational-center.vercel.app`;
  recent addresses are listed underneath. Before saving, the app checks that `<address>/ar/login`
  answers 200 within 5 seconds. If not, it shows «العنوان ده مش بيرد. اتأكد منه وجرّب تاني.» and keeps
  the old address. Addresses must use https://, except local and private-network ones such as
  `http://localhost:3000` or `http://192.168.1.5:3000`. Changing only the printer skips the check.
- **Printer**: the printer for direct (silent) printing, chosen from the installed printers.

Settings live in `%APPDATA%\سنتر صقر\config.json` (`{ url, recentUrls, printer }`); the window size
and position are in `window-state.json` next to it.

Other keys: F5 or Ctrl+R reloads, Ctrl+= / Ctrl+- / Ctrl+0 zoom.

If the site does not load, the app shows «مفيش إنترنت — هنحاول تاني تلقائي» and retries every 10 seconds
and whenever Windows reports the network is back.

## Printing from the website

Inside the app (and only there) the site's pages get `window.saqrDesktop`:

```js
if (window.saqrDesktop) {
  const result = await window.saqrDesktop.print({ silent: true, copies: 1 });
  // result is { ok: true } or { ok: false, error }
} else {
  window.print(); // a normal browser
}
```

- `silent: true` prints the current page straight to the printer chosen in settings, with no dialog.
  If no printer is chosen, the normal print dialog opens instead.
- `silent` must be a boolean and `copies` a whole number from 1 to 10; anything else is refused.
- `window.saqrDesktop.version` is the app version.

Only pages on the configured address can print. Links to other sites open in the default browser.

## Sending campaigns from this computer (1.1.0)

The site's WhatsApp phones page turns the computer it is open on into one that sends. From then on the
app keeps the linked phones connected ([Baileys](https://github.com/WhiskeySockets/Baileys), the
WhatsApp Web protocol) and sends the campaigns, as the site tells it to: which phone, which number,
when. Daily limits, speed and hours are set on the site.

- `lib/sender/host.js` runs in the main process: keeps the computer's key in `sender.json` (encrypted
  by Windows for this user), runs the worker and starts it again if it dies.
- `lib/sender/worker.js` runs in its own process: `engine.js` checks in with the site
  (`/api/sender/sync`) and takes one number at a time per phone, `phones.js` holds the WhatsApp
  connections, `journal.js` writes each message down before it goes, so none goes twice after a
  crash, `media.js` downloads the campaigns' files. Everything is under `sender/` in the app's folder;
  the WhatsApp logins there are encrypted.
- While it is a sending computer the app starts with Windows (tray icon only), closing the window
  leaves it in the tray, and Windows doesn't sleep in the middle of a campaign. **Quit from the tray
  icon stops the sending.**
- Removing the computer on the site logs its phones out and erases the key and the logins.
- Incoming messages are never read, kept or passed on.

`npm test` covers all of it with a fake WhatsApp; the site's
`tests/server/whatsapp/sync-chaos.test.ts` runs the real engine against the real server code with
crashes and lost answers.
