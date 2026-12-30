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
(paste / Enter)  ┘   JSON API + HTML    └─ D1: jots, devices, push subscriptions,
                          ▲                         check-offs, day's digest
            one long random key per device
                          ▲
        feeds, weather ── built by its own hourly cron from 6:45 AM ET
```

- **One screen:** a box, `screenshot` and `jot`. A `jot` and `today` row sits at the top of every page, and `setup` and the reminder state sit in the footer. The look follows the system light or dark setting. Paste or drop an image and it saves at once. Enter saves text. Screenshots are shrunk in the browser before upload.
- **back tonight** holds new jots and ladder jots that came due. **later** holds parked ones. Each has `done` and `later`.
- **Later ladder:** +7 days, +30 days, then Someday with no reminders.
- **today (`/today`):** four check-offs (cold water, skincare, read the highlights, morning walk with the Cambridge forecast), a day streak and a 7-day row, then the highlights, linked headlines grouped under section labels. A day counts only when every item is checked. Days follow America/New_York. Edit the routine and skincare steps in `src/today.ts`.
- **Daily digest:** a cron of its own, hourly at :45, builds it from 6:45 AM America/New_York, so a build that runs long never holds up a push. Later runs retry only if nothing was stored. Each section takes the newest unseen item of each source in turn, up to 3 links a section, and skips anything shown in the last 7 days. A source that fails is logged and skipped. Edit sources, look-backs and the 3 in `src/digest.ts`.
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
| `public/` | The app: capture page, `/today` page, CSS, service worker, manifest, `/setup` page |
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
npx wrangler deploy                     # creates the D1 database on first run
npm run migrate
```

Set `VAPID_SUBJECT` (a `mailto:` address) as a Worker variable in the Cloudflare dashboard. Then create a one-time setup link (valid 1 hour) for each device and open it on that device:

```sh
curl -X POST -H "Authorization: Bearer $ADMIN_TOKEN" https://<your-worker>.workers.dev/api/admin/setup-link
```

The `/setup` page then shows the address and device key and lists the steps for iPhone (Home Screen app, jot and jot a thought shortcuts with Back Tap), Android (installed app and share sheet), Windows (Chrome or Edge app with a Ctrl+Alt+J shortcut) and Mac (Chrome or Safari app with a Shortcuts hotkey). Reminders are off until you tap `turn on reminders` in the app.

Develop locally with `npm test`, `npm run typecheck` and `npm run e2e`.
