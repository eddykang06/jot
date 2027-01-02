// End-to-end run against `wrangler dev` with a local D1: node scripts/e2e.mjs
import { spawn, execSync, execFileSync } from "node:child_process";
import { createServer } from "node:http";
import { randomBytes } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import jsQR from "jsqr";
import { chromium } from "playwright";
import { SHORTCUTS } from "../public/guide.js";

// A port the system says is free, so runs from other checkouts on the same computer cannot answer this one.
const PORT = await new Promise((r) => { const s = createServer().listen(0, "127.0.0.1", () => { const { port } = s.address(); s.close(() => r(port)); }); });
const BASE = `http://127.0.0.1:${PORT}`, ADMIN = "admin-" + randomBytes(8).toString("hex");
// Everything runs in a temporary folder and passes values as flags, so a developer's .dev.vars and local D1 stay untouched.
// Stands in for northstar, so /today's redirect is followed without leaving this computer.
const northstar = createServer((_, res) => res.writeHead(200, { "Content-Type": "text/html" }).end("northstar"));
await new Promise((r) => northstar.listen(0, "127.0.0.1", r));
const NORTHSTAR = `http://127.0.0.1:${northstar.address().port}/`;
const state = mkdtempSync(join(tmpdir(), "qd-e2e-"));
execSync(`npx wrangler d1 migrations apply jot --local --persist-to ${state}`, { stdio: "ignore" });
// wrangler dev applies --var to the first Worker only, so jot runs from a copy of its config with the admin token and absolute paths.
const root = fileURLToPath(new URL("..", import.meta.url));
writeFileSync(join(state, "jot.toml"), readFileSync(join(root, "wrangler.toml"), "utf8")
  .replace(/^(main|directory|migrations_dir) = "(.+)"$/gm, (_, k, v) => `${k} = "${join(root, v)}"`)
  .replace(/^NORTHSTAR_URL = .*$/m, `NORTHSTAR_URL = "${NORTHSTAR}"`)
  .replace("[vars]\n", `[vars]\nADMIN_TOKEN = "${ADMIN}"\n`));
// northstar's stand-in is the public Worker. It reaches jot's Inbox and jot's front door through service bindings, so one run covers both.
writeFileSync(join(state, "consumer.toml"), `name = "consumer"
main = "${fileURLToPath(new URL("./e2e-consumer.mjs", import.meta.url))}"
compatibility_date = "2025-01-01"
[[services]]
binding = "JOT"
service = "jot"
entrypoint = "Inbox"
[[services]]
binding = "JOT_HTTP"
service = "jot"
`);
const dev = spawn("npx", ["wrangler", "dev", "-c", join(state, "consumer.toml"), "-c", join(state, "jot.toml"), "--port", String(PORT), "--persist-to", state,], { stdio: "ignore", detached: true });
const stop = () => { try { process.kill(-dev.pid); } catch {} rmSync(state, { recursive: true, force: true }); };
process.on("exit", stop);

/** Reads a QR code drawn as uqr's SVG, whose modules are 10-unit squares in one path. */
function scanQr(svg) {
  const units = Number(/viewBox="0 0 (\d+)/.exec(svg)[1]), px = 4, size = (units / 10) * px;
  const rgba = new Uint8ClampedArray(size * size * 4).fill(255);
  for (const [, x, y] of svg.matchAll(/M(\d+),(\d+)h10/g)) {
    for (let dy = 0; dy < px; dy++) for (let dx = 0; dx < px; dx++) {
      const i = ((Number(y) / 10) * px + dy) * size + (Number(x) / 10) * px + dx;
      rgba.fill(0, i * 4, i * 4 + 3);
    }
  }
  return jsQR(rgba, size, size)?.data;
}

try {
  for (let i = 0; ; i++) {
    try { if ((await fetch(BASE + "/api/dumps")).status === 401) break; } catch {}
    if (i > 120) throw new Error("wrangler dev did not start");
    await new Promise((r) => setTimeout(r, 500));
  }
  const post = (path, body, headers = {}) => fetch(BASE + path, { method: "POST", body, headers });

  // The setup page must load directly, not redirect.
  const page = await fetch(BASE + "/setup", { redirect: "manual" });
  assert.equal(page.status, 200);
  assert.match(await page.text(), /<h1>setup<\/h1>/);
  assert.equal((await fetch(BASE + "/", { redirect: "manual" })).status, 200);

  // setup-key
  assert.equal((await post("/api/admin/setup-link", "", { Authorization: "Bearer nope" })).status, 401);
  const sl = await post("/api/admin/setup-link", "", { Authorization: `Bearer ${ADMIN}` });
  const { url, error } = await sl.json();
  assert.ok(url, `setup-link: ${sl.status} ${error}`);
  const token = new URL(url).searchParams.get("t");
  const tz = "America/New_York";

  // install-signs-itself-in: the page and its manifest both start the installed app at the setup link.
  const linked = await (await fetch(`${BASE}/setup?t=${token}`)).text();
  assert.match(linked, new RegExp(`<link rel="manifest" href="/manifest.webmanifest\\?t=${token}">`));
  const manifest = await (await fetch(`${BASE}/manifest.webmanifest?t=${token}`)).json();
  assert.equal(manifest.start_url, `/setup?t=${token}`);
  assert.equal(manifest.id, "/", "one app identity for every link");
  assert.equal((await (await fetch(BASE + "/manifest.webmanifest")).json()).start_url, "/");
  const peek = await fetch(`${BASE}/api/setup?t=${token}`);
  assert.equal(peek.status, 200, "checking a link does not use it");
  assert.equal((await peek.json()).url, url);
  console.log("install-signs-itself-in ok");

  const setup = await post("/api/setup", JSON.stringify({ token, name: "e2e", tz }));
  assert.equal(setup.status, 200);
  const { key } = await setup.json();
  assert.ok(key.length >= 40);
  assert.equal((await post("/api/setup", JSON.stringify({ token, name: "again", tz }))).status, 410, "setup link is one-time");
  assert.equal((await fetch(`${BASE}/api/setup?t=${token}`)).status, 410);
  const auth = { Authorization: `Bearer ${key}` };
  assert.equal((await fetch(BASE + "/api/dumps", { headers: { Authorization: "Bearer wrong" } })).status, 401);
  console.log("setup-key ok");

  // add-a-device: a set-up device makes the next link, no admin token needed.
  assert.equal((await post("/api/setup-link", "")).status, 401);
  const added = await (await post("/api/setup-link", "", auth)).json();
  assert.equal(added.expires_in_minutes, 1440);
  const second = await post("/api/setup", JSON.stringify({ token: new URL(added.url).searchParams.get("t"), name: "phone", tz }));
  assert.equal(second.status, 200);
  assert.notEqual((await second.json()).key, key);
  console.log("add-a-device ok");

  // Intent (shortcut links iOS accepts): Shortcuts imports from a link only on icloud.com, so each shortcut downloads,
  // signed and named as the shortcut it imports as, because connect runs it by that name.
  for (const s of SHORTCUTS) {
    const r = await fetch(BASE + s.file);
    assert.equal(r.status, 200);
    assert.equal(r.headers.get("Content-Type"), "application/octet-stream");
    assert.equal(r.headers.get("Content-Disposition"), `attachment; filename="${s.name}.shortcut"`);
    assert.equal(Buffer.from(await r.arrayBuffer()).subarray(0, 4).toString(), "AEA1", "served signed");
  }
  console.log("shortcut-downloads ok");

  // save-text-fast
  const draft = { ...auth, "Content-Type": "text/plain", "Idempotency-Key": "e2e-draft" };
  const t0 = performance.now();
  const r = await post("/api/dumps", "check the flight price again", draft);
  const ms = performance.now() - t0;
  assert.equal(r.status, 201);
  assert.ok(ms < 1000, `save took ${ms} ms`);
  console.log(`save-text ok in ${Math.round(ms)} ms`);
  // Intent (double taps act once): a second Enter during a slow save, or a retry, resends the draft's key and stores no copy.
  const { id: textId } = await r.json();
  assert.equal((await (await post("/api/dumps", "check the flight price again", draft)).json()).id, textId);
  assert.equal((await post("/api/dumps", "  ", { ...auth, "Content-Type": "text/plain" })).status, 400);
  const png = Buffer.alloc(1_600_000, 1);
  assert.equal((await post("/api/dumps", png, { ...auth, "Content-Type": "image/jpeg" })).status, 413);
  const img = readFileSync(new URL("../docs/setup-back-tap.png", import.meta.url));
  const shot = { ...auth, "Content-Type": "image/png", "X-Text": encodeURIComponent("receipt"), "Idempotency-Key": "e2e-shot" };
  const ir = await post("/api/dumps", img, shot);
  assert.equal(ir.status, 201);
  const { id: imgId } = await ir.json();
  const got = await fetch(`${BASE}/api/dumps/${imgId}/image`, { headers: auth });
  assert.equal(got.headers.get("Content-Type"), "image/png");
  // equals, not deepEqual: deepEqual's failure message diffs every byte and ran a failing run out of memory.
  assert.ok(Buffer.from(await got.arrayBuffer()).equals(img), "the screenshot comes back byte for byte");
  // Intent (a repeat save never rewrites the first screenshot): a retry with the same key gets the first id, and its image stays.
  const retry = await post("/api/dumps", readFileSync(new URL("../docs/setup-iphone.png", import.meta.url)), shot);
  assert.equal((await retry.json()).id, imgId);
  assert.ok(Buffer.from(await (await fetch(`${BASE}/api/dumps/${imgId}/image`, { headers: auth })).arrayBuffer()).equals(img), "the first screenshot stays");
  // Screenshots live in KV. Seconds until each one expires, or undefined for one kept for good.
  const expiresIn = (id) => {
    const keys = JSON.parse(execFileSync("npx", ["wrangler", "kv", "key", "list", "--binding", "IMAGES", "--local", "--persist-to", state], { encoding: "utf8" }));
    const { expiration } = keys.find((k) => k.name === String(id));
    return expiration && expiration - Date.now() / 1000;
  };
  assert.equal(expiresIn(imgId), undefined, "an open jot keeps its screenshot");
  let list = await (await fetch(BASE + "/api/dumps", { headers: auth })).json();
  assert.equal(list.later.length, 0, "new jots are on northstar's plan, not in the page's later list");

  // ladder + done: later names the rung the jot was on when tapped
  const later = (id, rung) => post(`/api/dumps/${id}/later`, JSON.stringify({ rung }), auth);
  assert.equal((await later(textId, 0)).status, 200);
  // Intent (double taps act once): the second tap of a double-click still names rung 0, so the jot moves one rung.
  assert.equal((await later(textId, 0)).status, 409);
  list = await (await fetch(BASE + "/api/dumps", { headers: auth })).json();
  const d1 = list.later[0];
  assert.equal(d1.rung, 1);
  assert.ok(Math.abs(d1.due_at - (Date.now() + 7 * 86400e3)) < 60e3);
  await later(textId, 1);
  await later(textId, 2);
  list = await (await fetch(BASE + "/api/dumps", { headers: auth })).json();
  assert.equal(list.later[0].status, "someday");
  await post(`/api/dumps/${imgId}/done`, "", auth);
  // Intent (double taps act once): later from a stale tab or another device cannot reopen a done jot.
  assert.equal((await later(imgId, 0)).status, 409);
  list = await (await fetch(BASE + "/api/dumps", { headers: auth })).json();
  assert.equal(list.later.length, 1);
  // Intent (done jots stop filling storage): a done jot's screenshot goes 30 days later.
  const left = expiresIn(imgId);
  assert.ok(Math.abs(left - 30 * 86400) < 120, `done screenshot expires in ${left} s`);
  console.log("ladder and done ok");

  // Intent (AHD-13 jot-handoff): northstar lists, moves and reads jots through the Inbox service binding, with the
  // America/New_York day of each, and the public Worker has no route to those calls.
  const rpc = (call, ...args) => post(`/rpc/${call}`, JSON.stringify(args)).then((r) => (call === "image" ? r : r.json()));
  const ny = (ms) => new Intl.DateTimeFormat("en-CA", { timeZone: tz }).format(ms);
  const { id: chargerId } = await (await post("/api/dumps", "buy a charger", { ...auth, "Content-Type": "text/plain" })).json();
  const { id: boardingId } = await (await post("/api/dumps", img, { ...auth, "Content-Type": "image/png", "X-Text": encodeURIComponent("boarding pass"), "Idempotency-Key": "e2e-boarding" })).json();
  const shape = (l) => l.map((j) => [j.text, j.has_image, j.status, j.rung, j.day]).sort();
  const today = ny(Date.now());
  assert.deepEqual(shape(await rpc("list")), [
    ["boarding pass", true, "open", 0, today],
    ["buy a charger", false, "open", 0, today],
    ["check the flight price again", false, "someday", 3, null],
  ], "open jots only: the done screenshot is left out, someday has no day");
  const [boarding] = (await rpc("list")).filter((j) => j.id === boardingId);
  assert.equal(typeof boarding.created_at, "number");
  assert.equal(boarding.due_at, null);

  assert.equal(await rpc("later", chargerId, 0), "ok");
  assert.equal(await rpc("later", chargerId, 0), "moved", "a second later from the same rung changes nothing");
  assert.equal(await rpc("later", 999_999, 0), "missing");
  const [parked] = (await rpc("list")).filter((j) => j.id === chargerId);
  assert.equal(parked.rung, 1);
  assert.ok(Math.abs(parked.due_at - (Date.now() + 7 * 86400e3)) < 60e3);
  assert.equal(parked.day, ny(parked.due_at), "a laddered jot belongs to its due day");

  const shown = await rpc("image", boardingId);
  assert.equal(shown.headers.get("Content-Type"), "image/png");
  assert.ok(Buffer.from(await shown.arrayBuffer()).equals(img), "the screenshot streams back byte for byte");
  assert.equal(await (await rpc("image", chargerId)).text(), "null", "a jot without a screenshot has no image");

  assert.equal(await rpc("done", chargerId), "ok");
  assert.equal(await rpc("done", boardingId), "ok");
  assert.equal(await rpc("done", boardingId), "moved", "a second done changes nothing");
  assert.equal(await rpc("done", 999_999), "missing");
  assert.equal(await rpc("later", boardingId, 0), "moved", "later cannot reopen a done jot");
  assert.deepEqual(shape(await rpc("list")), [["check the flight price again", false, "someday", 3, null]]);
  const kept = expiresIn(boardingId);
  assert.ok(Math.abs(kept - 30 * 86400) < 120, `done screenshot expires in ${kept} s`);
  assert.match((await rpc("done", "1; DROP TABLE dumps")).error, /integer/, "a bad id is refused before any write");
  console.log("inbox ok");

  // Intent (AHD-13 jot-handoff): the Inbox is reachable only through the binding, never over the internet.
  for (const path of ["/inbox", "/list", "/api/inbox", "/api/inbox/list"]) {
    for (const headers of [{}, auth]) {
      const r = await fetch(BASE + path, { method: "POST", headers, body: "[]" });
      assert.ok([401, 404].includes(r.status), `${path} answered ${r.status}`);
    }
  }
  console.log("inbox-private ok");

  // Intent (AHD-13 jot-handoff): /today goes to northstar, and jot keeps no routine, digest or check-off API.
  for (const path of ["/today", "/today?x=1"]) {
    const r = await fetch(BASE + path, { redirect: "manual" });
    assert.equal(r.status, 302);
    assert.equal(r.headers.get("Location"), NORTHSTAR);
  }
  for (const path of ["/api/today", "/api/today/check", "/api/push", "/api/config", "/api/me"]) {
    assert.equal((await fetch(BASE + path, { method: "POST", headers: auth, body: "{}" })).status, 404, path);
  }
  console.log("today-retired ok");

  const browser = await chromium.launch();
  try {
    const ctx = await browser.newContext();
    await ctx.addInitScript((k) => localStorage.setItem("qd-key", k), key);
    const page = await ctx.newPage();
    page.setDefaultTimeout(5000);
    const statusIs = (text) => page.waitForFunction((t) => document.getElementById("status").textContent === t, text);
    const texts = async () => { return (await rpc("list")).map((x) => x.text); };
    await page.goto(BASE + "/");
    await page.evaluate(() => navigator.serviceWorker.ready);
    await ctx.setOffline(true);
    await page.fill("#box", "jotted offline");
    await page.click("button.primary");
    await statusIs("offline. 1 jot will send when you're back.");
    await page.reload();
    await statusIs("offline. 1 jot will send when you're back.");
    await ctx.setOffline(false);
    await statusIs("saved");
    assert.ok((await texts()).includes("jotted offline"), "the waiting jot is sent once the network returns");
    // jot stores this save, but its answer is lost on the way back, so the jot waits and is sent again with its key.
    await page.route("**/api/dumps", async (r) => { if (r.request().method() !== "POST") return r.continue(); await r.fetch(); await r.abort("internetdisconnected"); });
    await page.fill("#box", "answer lost");
    await page.click("button.primary");
    await statusIs("offline. 1 jot will send when you're back.");
    await page.unroute("**/api/dumps");
    await ctx.setOffline(true);
    await ctx.setOffline(false);
    await statusIs("saved");
    assert.equal((await texts()).filter((t) => t === "answer lost").length, 1, "a resent jot is stored once");
    await page.route("**/api/dumps", (r) => (r.request().method() === "POST" ? r.fulfill({ status: 503, json: { error: "Service unavailable" } }) : r.continue()));
    await page.goto(BASE + "/?title=&text=a+shared+link&url=https%3A%2F%2Fexample.com");
    await statusIs("not saved: service unavailable");
    assert.equal(await page.inputValue("#box"), "a shared link\nhttps://example.com", "a refused share stays in the box");
    await page.unroute("**/api/dumps");
    // Intent (AHD-13 jot-handoff): the page keeps its box and later list, with one line to northstar's plan,
    // and no reminders or today link.
    await page.goto(BASE + "/");
    await page.waitForSelector("#later li");
    assert.deepEqual(await page.$$eval("#later li p", (ps) => ps.map((p) => p.textContent)), ["check the flight price again"]);
    assert.equal(await page.getAttribute("#plan a", "href"), "/today");
    assert.equal(await page.locator("#s-tonight, #notify, nav").count(), 0);
    // Intent (AHD-13 jot-handoff): a device that cached /today under the old service worker still lands on northstar.
    await page.evaluate(async () => (await caches.open("shell")).put("/today", new Response("old today page")));
    await page.goto(BASE + "/today");
    assert.equal(page.url(), NORTHSTAR, "a cached /today is never served");
    assert.equal(await page.textContent("body"), "northstar");
    console.log("offline-safe ok");

    // Intent (iPhone setup, stress tested): each setup token state shows its screen, the Home Screen app signs itself in
    // once, its add links open each signed file in Safari, and connect hands the shortcuts a key that saves jots.
    const IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Mobile/15E148 Safari/604.1";
    const open = async (path, { ua = IPHONE, standalone = false, key: k } = {}) => {
      const c = await browser.newContext({ userAgent: ua, viewport: { width: 390, height: 844 } });
      await c.addInitScript(([sa, k]) => {
        if (sa) Object.defineProperty(navigator, "standalone", { value: true });
        if (k) localStorage.setItem("qd-key", k);
      }, [standalone, k]);
      const pg = await c.newPage();
      pg.setDefaultTimeout(5000);
      await pg.goto(BASE + path);
      return pg;
    };
    const newToken = async () => new URL((await (await post("/api/admin/setup-link", "", { Authorization: `Bearer ${ADMIN}` })).json()).url).searchParams.get("t");
    const says = (pg, text) => pg.waitForFunction((t) => document.getElementById("why").textContent.startsWith(t), text);
    const USED = "this setup link was used or has expired.", NONE = "jot isn't set up on this device.";
    const stale = await newToken();
    execFileSync("npx", ["wrangler", "d1", "execute", "jot", "--local", "--persist-to", state, "--command", "UPDATE setup_links SET expires_at = 0 WHERE used_at IS NULL"], { stdio: "ignore" });
    await says(await open(`/setup?t=${stale}`), USED);
    await says(await open(`/setup?t=${token}`), USED);
    await says(await open("/setup?t=not-a-token"), USED);
    await says(await open("/setup"), NONE);
    await says(await open("/setup?t="), NONE);
    await says(await open(`/setup?t=${token}`, { standalone: true }), USED);
    const fresh = await newToken();
    const safari = await open(`/setup?t=${fresh}`);
    await safari.waitForSelector("#guide:not([hidden])");
    assert.equal(await safari.locator("#steps li").count(), 4, "Safari 26 shows its 4 Home Screen steps");
    assert.equal(await safari.evaluate(() => localStorage.getItem("qd-key")), null, "Safari stores no key");
    const app = await open(`/setup?t=${fresh}`, { standalone: true });
    await app.waitForSelector("#backtap:not([hidden]) #done:not([hidden])");
    assert.equal(await app.locator("#ready").count(), 0, "setup has no reminders step");
    assert.equal(await app.locator("#backtap-steps li").count(), 11, "a repeated tap draws the steps once");
    const appKey = await app.evaluate(() => localStorage.getItem("qd-key"));
    assert.equal((await fetch(`${BASE}/api/setup?t=${fresh}`)).status, 410, "the first open uses the link");
    const adds = await app.$$eval("#get-this, #get-thought", (as) => as.map((a) => a.getAttribute("href")));
    assert.deepEqual(adds, SHORTCUTS.map((s) => `x-safari-${BASE}${s.file}`), "a Home Screen app opens each shortcut in Safari");
    for (const href of adds) assert.equal((await fetch(href.replace("x-safari-", ""))).headers.get("Content-Disposition")?.startsWith("attachment"), true);
    const connect = new URL(await app.getAttribute("#connect", "href"));
    assert.equal(`${connect.protocol}//${connect.host}`, "shortcuts://run-shortcut");
    assert.equal(connect.searchParams.get("name"), SHORTCUTS[0].name);
    assert.equal(connect.searchParams.get("input"), "text");
    const config = JSON.parse(connect.searchParams.get("text"));
    assert.deepEqual(config, { jot_url: BASE, jot_key: appKey });
    // What jot this and jot a thought send once connected: a screenshot, and a typed thought.
    const shortcutAuth = { Authorization: `Bearer ${config.jot_key}` };
    assert.equal((await post("/api/dumps", img, { ...shortcutAuth, "Content-Type": "image/jpeg" })).status, 201);
    assert.equal((await post("/api/dumps", JSON.stringify({ text: "a thought" }), { ...shortcutAuth, "Content-Type": "application/json" })).status, 201);
    assert.equal((await post("/api/dumps", JSON.stringify({ text: "" }), { ...shortcutAuth, "Content-Type": "application/json" })).status, 400);
    // The Home Screen app relaunches at its used setup link and goes straight to jot.
    await app.goto(`${BASE}/setup?t=${fresh}`);
    await app.waitForURL(`${BASE}/`);
    await app.goto(`${BASE}/setup`);
    await app.waitForSelector("#backtap:not([hidden])");
    assert.equal(await app.isHidden("#done"), true);
    const browserTab = await open("/setup", { key: appKey });
    await browserTab.waitForSelector("#backtap:not([hidden])");
    assert.deepEqual(await browserTab.$$eval("#get-this, #get-thought", (as) => as.map((a) => a.getAttribute("href"))),
      SHORTCUTS.map((s) => BASE + s.file), "Safari downloads in place");
    console.log("iphone-setup ok");

    // Intent (QR codes drawn on the page): a computer's setup link and its show code each draw a code that opens the link.
    const scanImg = async (pg, sel) => { const src = await pg.getAttribute(sel, "src"); return scanQr(decodeURIComponent(src.slice(src.indexOf(",") + 1))); };
    const DESKTOP = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36";
    const pcToken = await newToken();
    const pc = await open(`/setup?t=${pcToken}`, { ua: DESKTOP });
    await pc.waitForSelector("#phone:not([hidden])");
    assert.equal(await scanImg(pc, "#phone img"), `${BASE}/setup?t=${pcToken}`, "the phone code opens the same link");
    const shown = await open("/setup", { ua: DESKTOP, key: appKey });
    await shown.context().setOffline(true);
    await shown.click("#add");
    await shown.waitForFunction(() => document.getElementById("status").textContent === "could not make a code. try again.");
    await shown.context().setOffline(false);
    await shown.click("#add");
    await shown.waitForSelector("#code:not([hidden])");
    const shownUrl = await shown.getAttribute("#link", "href");
    assert.equal(await scanImg(shown, "#code img"), shownUrl);
    assert.equal((await fetch(`${BASE}/api/setup?t=${new URL(shownUrl).searchParams.get("t")}`)).status, 200);
    console.log("qr-in-page ok");
  } finally {
    await browser.close();
  }
  console.log("E2E PASS");
} finally {
  stop(); northstar.close();
}
process.exit(0);
