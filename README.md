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

Save a thought or screenshot in about two taps or keys, then get one evening push with what is still open. A Today page holds the morning routine as check-offs next to a short daily digest the Worker builds itself.

```
iPhone, Android ─┐                      ┌─ cron every 15 min ─ Web Push (VAPID)
Windows, Mac ────┼─► Cloudflare Worker ─┤                      "3 to look at, 1 back from later"
(paste / Enter)  ┘   JSON API + HTML    ├─ KV: screenshots
                          ▲             └─ D1: jots, devices, push subscriptions,
            one long random key per device          check-offs, day's digest
                          ▲
        feeds, weather ── its own cron, one source a minute from 6:45 AM ET
```

- **One screen:** a box, `screenshot` and `jot`. A `jot` and `today` row sits at the top of every page, and `setup` and the reminder state sit in the footer. The look follows the system light or dark setting. Paste or drop an image and it saves at once. Enter saves text. Screenshots are shrunk in the browser before upload. jot opens with no network, and a jot saved offline waits on the device and sends when the network returns.
- **back tonight** holds new jots and ladder jots that came due. **later** holds parked ones. Each has `done` and `later`. A done jot's screenshot is deleted 30 days later.
- **Later ladder:** +7 days, +30 days, then Someday with no reminders.
- **today (`/today`):** four check-offs (cold water, skincare, read the highlights, morning walk with the Cambridge forecast), a day streak and a 7-day row, then the highlights, linked headlines grouped under section labels. A day counts only when every item is checked. Days follow America/New_York. Edit the routine and skincare steps in `src/today.ts`.
- **Daily digest:** a cron of its own runs each minute from :45 to :59, so a build never holds up a push. From 6:45 AM America/New_York each run reads one source, and only a feed's newest 20 items, which keeps each run's CPU time small on the free plan. The last run writes the digest by about 7 AM. A build where no source answered starts over the next hour. Each section takes the newest unseen item of each source in turn, up to 3 links a section, and skips anything shown in the last 7 days. A source that fails is logged and skipped. Edit sources, look-backs and the 3 in `src/digest.ts`.
- **Morning push:** 7:15 AM in the device's time zone, "good morning. 4 to do, 4 highlights.", opening `/today`. Skipped once everything is checked.
- **Evening review:** one push per device at its review time (9 PM, in the device's own time zone) with today's open jots and ladder jots due.

## Layout

| Path | Purpose |
| --- | --- |
| `src/index.ts` | Worker: JSON API, setup links, cron entry |
| `src/ladder.ts`, `src/remind.ts` | Later ladder and push-time rules |
| `src/today.ts` | Routine items, streak, morning push text |
| `src/digest.ts` | Digest sources, feed parsing and the daily build |
| `src/push.ts` | Web Push encryption and VAPID signing (WebCrypto only) |
| `public/` | The app: capture page, `/today` page, CSS, service worker, manifest |
| `public/setup.js`, `public/guide.js`, `public/uqr.js` | The `/setup` page, its QR codes and its drawn steps for each browser, Back Tap and hotkeys |
| `shortcuts/`, `scripts/shortcuts.sh` | The iPhone shortcuts in [Cherri](https://cherrilang.org), signed into `public/shortcuts/` and served as downloads by `public/_headers` |
| `migrations/` | D1 schema |
| `test/`, `scripts/e2e.mjs` | Unit tests and an end-to-end run against `wrangler dev` |

## Quick start

Needs Node 22 and a free Cloudflare account. Nothing secret lives in this repo.

```sh
git clone https://github.com/eddykang06/jot && cd jot
npm install
npx wrangler login                      # or set CLOUDFLARE_API_TOKEN
npm run keys | npx wrangler secret put VAPID_JWK
openssl rand -hex 24 | tee /dev/stderr | npx wrangler secret put ADMIN_TOKEN   # keep the printed token
npx wrangler deploy                     # creates the D1 database and KV namespace on first run
npm run migrate
```

Set `VAPID_SUBJECT` (a `mailto:` address) as a Worker variable in the Cloudflare dashboard. Then make a setup link for your first device and open its `url` there:

```sh
curl -X POST -H "Authorization: Bearer $ADMIN_TOKEN" https://<your-worker>.workers.dev/api/admin/setup-link
```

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

On the first open jot offers reminders, which need the Home Screen app on iPhone (iOS 16.4 or later). Then an iPhone moves on to Back Tap. Each shortcut downloads in Safari and opens in Shortcuts, and one more tap connects them to jot, so nothing is pasted. Double tap the back of the phone to jot what is on screen, or triple tap to type a thought. On a Windows PC or Mac, `setup` also shows how to give jot a hotkey.

<p align="center">
  <img src="docs/setup-iphone.png" alt="jot's iPhone setup: tap Share, View More, Add to Home Screen, then Add" width="300">
  <img src="docs/setup-back-tap.png" alt="jot's Back Tap setup: download each shortcut in Safari and add it, connect them, then pick them in Settings, Accessibility, Touch, Back Tap" width="300">
</p>
