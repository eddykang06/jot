<h1 align="center">quick-dump</h1>

<p align="center">
  <a href="https://quick-dump.qd-964695.workers.dev"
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

Save a thought or screenshot in about two taps or keys, then get one evening push with what is still open.

```
iPhone, Android ─┐                      ┌─ cron every 15 min ─ Web Push (VAPID)
Windows, Mac ────┼─► Cloudflare Worker ─┤                      "3 to look at, 1 back from Later"
(paste / Enter)  ┘   JSON API + HTML    └─ D1: dumps, devices, push subscriptions
                          ▲
            one long random key per device
```

- **One screen:** a box, `+ Screenshot` and `Dump`. Paste or drop an image and it saves at once; Enter saves text. Screenshots are shrunk in the browser before upload.
- **Back tonight** holds new dumps and ladder dumps that came due. **Later** holds parked ones. Each has Done and Later.
- **Later ladder:** +7 days, +30 days, then Someday with no reminders.
- **Evening review:** one push per device at its review time (9 PM, in the device's own time zone) with today's open dumps and ladder dumps due.

## Layout

| Path | Purpose |
| --- | --- |
| `src/index.ts` | Worker: JSON API, setup links, cron entry |
| `src/ladder.ts`, `src/remind.ts` | Later ladder and review-time rules |
| `src/push.ts` | Web Push encryption and VAPID signing (WebCrypto only) |
| `public/` | The app: HTML, CSS, JS, service worker, manifest, `/setup` page |
| `migrations/` | D1 schema |
| `test/`, `scripts/e2e.mjs` | Unit tests; end-to-end run against `wrangler dev` |

## Quick start

Needs Node 22 and a free Cloudflare account. Nothing secret lives in this repo.

```sh
git clone https://github.com/eddykang06/quick-dump && cd quick-dump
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

The `/setup` page then shows the address and device key and lists the steps for iPhone (Home Screen app, Dump and Dump a thought shortcuts with Back Tap), Android (installed app and share sheet), Windows (Chrome or Edge app with a Ctrl+Alt+D shortcut) and Mac (Chrome or Safari app with a Shortcuts hotkey). Reminders are off until you tap Turn on reminders in the app.

Develop locally with `npm test`, `npm run typecheck` and `npm run e2e`.
