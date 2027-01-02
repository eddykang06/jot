<p align="center">
  <img src="public/icon-512.png" alt="jot logo" width="120">
</p>

<h1 align="center">jot</h1>

<p align="center">
  <a href="https://jot.qd-964695.workers.dev"
    ><img
      alt="Live app"
      src="https://img.shields.io/badge/live%20app-open-F38020?style=flat-square"
  /></a>
  <a href="https://workers.cloudflare.com"
    ><img
      alt="Cloudflare Workers"
      src="https://img.shields.io/badge/Cloudflare%20Workers-serverless-F38020?style=flat-square"
  /></a>
  <a href="https://eddykang.com"
    ><img
      alt="Website"
      src="https://img.shields.io/badge/web-eddykang.com-555?style=flat-square"
  /></a>
</p>

<h3 align="center">Where your random ideas go.</h3>

Save a thought or screenshot in about two taps or keys. jot is the capture app: it keeps what you save and hands every open jot to [northstar](https://github.com/eddykang06/northstar), where the daily plan, the routine and the morning push live.

```
iPhone, Android ─┐                       ┌─ KV: screenshots
Windows, Mac ────┼─► Cloudflare Worker ──┤
(paste / Enter)  ┘   JSON API + HTML     └─ D1: jots, devices
                          │
           one long random key per device
                          │
   northstar ── service binding (Inbox) ──► list, done, later, image
```

- **One screen:** a box, `screenshot` and `jot`, with `setup` in the footer. The look follows the system light or dark setting. Paste or drop an image and it saves at once. Enter saves text. Screenshots are shrunk in the browser before upload. jot opens with no network, and a jot saved offline waits on the device and sends when the network returns.
- **later** holds jots you parked. Each has `done` and `later`. New jots and jots whose date has come appear on today's plan in northstar, and one line on the page links there. A done jot's screenshot is deleted 30 days later.
- **Later ladder:** +7 days, +30 days, then Someday with no reminders. A laddered jot returns to northstar's plan on its due day.
- **Inbox:** `src/inbox.ts` exports a `WorkerEntrypoint` with `list`, `done`, `later` and `image`. Only a Worker with a service binding to it can call them. `list` returns each open jot with its America/New_York day: the capture day when new, the due day when laddered, none for Someday. `done` and `later` are the same conditional writes the page uses, so a repeat changes nothing.
- **`/today`** redirects to northstar, set by `NORTHSTAR_URL` in `wrangler.toml`.

## Layout

| Path | Purpose |
| --- | --- |
| `src/index.ts` | Worker: JSON API, setup links, `/today` redirect |
| `src/inbox.ts`, `src/jots.ts` | The Inbox entrypoint for northstar and the jot reads and writes it shares with the API |
| `src/ladder.ts` | Later ladder |
| `public/` | The app: capture page, CSS, service worker, manifest, setup page |
| `public/setup.js`, `public/guide.js`, `public/uqr.js` | The `/setup` page, its QR codes and its drawn steps for each browser, Back Tap and hotkeys |
| `shortcuts/`, `scripts/shortcuts.sh` | The iPhone shortcuts in [Cherri](https://cherrilang.org), signed into `public/shortcuts/` and served as downloads by `public/_headers` |
| `migrations/` | D1 schema |
| `test/`, `scripts/e2e.mjs` | Unit tests and an end-to-end run against `wrangler dev`, with a stand-in for northstar |

## Quick start

Needs Node 22 and a free Cloudflare account. Nothing secret lives in this repo.

```sh
git clone https://github.com/eddykang06/jot && cd jot
npm install
npx wrangler login                      # or set CLOUDFLARE_API_TOKEN
openssl rand -hex 24 | tee /dev/stderr | npx wrangler secret put ADMIN_TOKEN   # keep the printed token
npx wrangler deploy                     # creates the D1 database and KV namespace on first run
npm run migrate
```

Then make a setup link for your first device and open its `url` there:

```sh
curl -X POST -H "Authorization: Bearer $ADMIN_TOKEN" https://<your-worker>.workers.dev/api/admin/setup-link
```

To read jots from another Worker on the same account, bind it with `[[services]]`, `binding = "JOT"`, `service = "jot"` and `entrypoint = "Inbox"`.

Develop locally with `npm test`, `npm run typecheck` and `npm run e2e`. The end-to-end run also drives headless Chromium, so install it once with `npx playwright install chromium`. To change the iPhone shortcuts, edit `shortcuts/` and run `scripts/shortcuts.sh` with [Cherri](https://github.com/electrikmilk/cherri) 3.0.1 on your `PATH`.

## Set up a device

A setup link signs one device in, with no key to copy. Each link works once, for a day. After the first device, open `setup` on it and tap `show code`, then scan the code with the next device's camera.

The link shows only the steps the device needs, drawn the way its system shows them:

- **iPhone and iPad:** add jot to the Home Screen with Share, then open it from there. It signs itself in.
- **Android:** one `install jot` button, or three steps in Chrome's menu.
- **Chrome or Edge on a computer:** one `install jot` button.
- **Mac Safari:** File, then Add to Dock.
- **Any other browser:** `open jot` uses it right there.

A computer's link also shows a code to scan, for setting up a phone.

After the first open an iPhone moves on to Back Tap. Each shortcut downloads in Safari and opens in Shortcuts, and one more tap connects them to jot, so nothing is pasted. Double tap the back of the phone to jot what is on screen, or triple tap to type a thought. On a Windows PC or Mac, `setup` also shows how to give jot a hotkey.

<p align="center">
  <img src="docs/setup-iphone.png" alt="jot's iPhone setup: tap Share, View More, Add to Home Screen, then Add" width="300">
  <img src="docs/setup-back-tap.png" alt="jot's Back Tap setup: download each shortcut in Safari and add it, connect them, then pick them in Settings, Accessibility, Touch, Back Tap" width="300">
</p>
