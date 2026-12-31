// End-to-end run against `wrangler dev` with a local D1: node scripts/e2e.mjs
import { spawn, execSync, execFileSync } from "node:child_process";
import { createServer } from "node:http";
import { webcrypto as c, createECDH, hkdfSync, createDecipheriv, randomBytes } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import assert from "node:assert/strict";
import jsQR from "jsqr";
import { chromium } from "playwright";
import { SHORTCUTS } from "../public/guide.js";

// A port the system says is free, so runs from other checkouts on the same computer cannot answer this one.
const PORT = await new Promise((r) => { const s = createServer().listen(0, "127.0.0.1", () => { const { port } = s.address(); s.close(() => r(port)); }); });
const BASE = `http://127.0.0.1:${PORT}`, ADMIN = "admin-" + randomBytes(8).toString("hex");
const jwk = JSON.stringify(await c.subtle.exportKey("jwk", (await c.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign"])).privateKey));
// Everything runs in a temporary folder and passes values as flags, so a developer's .dev.vars and local D1 stay untouched.
const state = mkdtempSync(join(tmpdir(), "qd-e2e-"));
const vars = ["--var", `ADMIN_TOKEN:${ADMIN}`, "--var", `VAPID_JWK:${jwk}`, "--var", "VAPID_SUBJECT:mailto:test@example.com"];
execSync(`npx wrangler d1 migrations apply jot --local --persist-to ${state}`, { stdio: "ignore" });
// A row for today keeps the cron from building a digest from live feeds, so this run stays offline.
const day = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" }).format();
const seeded = [{ section: "news", title: "A headline", url: "https://example.com/a" }, { section: "finance", title: "Another", url: "https://example.com/b" }];
execFileSync("npx", ["wrangler", "d1", "execute", "jot", "--local", "--persist-to", state, "--command",
  `INSERT INTO digests (day, weather, highlights, received_at) VALUES ('${day}', '34°F, clear', '${JSON.stringify(seeded)}', 0)`], { stdio: "ignore" });
const dev = spawn("npx", ["wrangler", "dev", "--port", String(PORT), "--test-scheduled", "--persist-to", state, ...vars], { stdio: "ignore", detached: true });
const stop = () => { try { process.kill(-dev.pid); } catch {} rmSync(state, { recursive: true, force: true }); };
process.on("exit", stop);

// Stand-in push service: records each push it receives.
const received = [];
const fake = createServer((req, res) => {
  const chunks = [];
  req.on("data", (d) => chunks.push(d));
  req.on("end", () => { received.push({ headers: req.headers, body: Buffer.concat(chunks) }); res.writeHead(201).end(); });
}).listen(0);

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
  assert.equal(list.tonight.length, 2);
  assert.equal(list.later.length, 0);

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
  assert.equal(list.tonight.length, 0);
  // Intent (done jots stop filling storage): a done jot's screenshot goes 30 days later.
  const left = expiresIn(imgId);
  assert.ok(Math.abs(left - 30 * 86400) < 120, `done screenshot expires in ${left} s`);
  console.log("ladder and done ok");

  // evening-review: one push at the device's review time, decryptable, not repeated
  await post("/api/dumps", "buy a charger", { ...auth, "Content-Type": "text/plain" });
  const ecdh = createECDH("prime256v1"), pub = ecdh.generateKeys(), authSecret = randomBytes(16);
  const b64u = (b) => Buffer.from(b).toString("base64url");
  await post("/api/push", JSON.stringify({ endpoint: `http://127.0.0.1:${fake.address().port}/push/1`, keys: { p256dh: b64u(pub), auth: b64u(authSecret) } }), auth);
  const hm = new Intl.DateTimeFormat("en-GB", { timeZone: tz, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date());
  // Park the other push 12 hours away so the wall clock cannot make it fire in this check.
  const opposite = (t) => `${String((Number(t.slice(0, 2)) + 12) % 24).padStart(2, "0")}${t.slice(2)}`;
  await post("/api/me", JSON.stringify({ tz, review_time: hm, morning_time: opposite(hm) }), auth);
  const cron = () => fetch(`${BASE}/__scheduled?cron=*/15+*+*+*+*`);
  await cron();
  for (let i = 0; i < 20 && !received.length; i++) await new Promise((r) => setTimeout(r, 250));
  assert.equal(received.length, 1, "one push at review time");
  assert.match(received[0].headers.authorization, /^vapid t=.+, k=.+$/);
  const m = received[0].body, asPub = m.subarray(21, 21 + m[20]), ct = m.subarray(21 + m[20]), salt = m.subarray(0, 16);
  const ikm = Buffer.from(hkdfSync("sha256", ecdh.computeSecret(asPub), authSecret, Buffer.concat([Buffer.from("WebPush: info\0"), pub, asPub]), 32));
  const d = createDecipheriv("aes-128-gcm", Buffer.from(hkdfSync("sha256", ikm, salt, "Content-Encoding: aes128gcm\0", 16)), Buffer.from(hkdfSync("sha256", ikm, salt, "Content-Encoding: nonce\0", 12)));
  d.setAuthTag(ct.subarray(-16));
  const plain = Buffer.concat([d.update(ct.subarray(0, -16)), d.final()]).toString().replace(/\x02$/, "");
  // Only "buy a charger" is new and open: Someday and done dumps are excluded.
  assert.deepEqual(JSON.parse(plain), { title: "back tonight", body: "1 to look at" });
  await cron();
  await new Promise((r) => setTimeout(r, 1000));
  assert.equal(received.length, 1, "not repeated the same local day");
  console.log("evening-review ok:", plain);

  // today-page: check-offs, streak, digest shown, morning push
  const getToday = async () => (await fetch(BASE + "/api/today", { headers: auth })).json();
  assert.equal((await fetch(BASE + "/api/today")).status, 401);
  assert.equal((await fetch(BASE + "/today", { redirect: "manual" })).status, 200);
  let today = await getToday();
  assert.deepEqual(today.items.map((i) => i.label), ["sip of cold water", "skincare", "read today's highlights", "morning walk"]);
  assert.deepEqual(today.digest, { weather: "34°F, clear", highlights: seeded });
  assert.equal(today.items[2].sub, "2 highlights");
  assert.equal(today.items[3].sub, "cambridge, ma: 34°F, clear");
  assert.equal((await fetch(BASE + "/api/today/digest", { method: "PUT", headers: auth, body: "{}" })).status, 404, "no endpoint takes a digest");
  const check = (item, done) => post("/api/today/check", JSON.stringify({ item, done }), auth).then((r) => r.json());
  assert.equal((await post("/api/today/check", JSON.stringify({ item: "nap", done: true }), auth)).status, 400);
  await check("water", true);
  await check("water", false);
  for (const id of ["water", "skincare", "highlights"]) today = await check(id, true);
  assert.equal(today.streak, 0, "three of four does not count");
  today = await check("walk", true);
  assert.equal(today.streak, 1);
  assert.equal(today.week.at(-1).done, true);

  // morning-push: 7:15 body names what is left and opens /today
  await check("walk", false);
  await check("water", false);
  await post("/api/me", JSON.stringify({ tz, review_time: opposite(hm), morning_time: hm }), auth);
  await cron();
  for (let i = 0; i < 20 && received.length < 2; i++) await new Promise((r) => setTimeout(r, 250));
  assert.equal(received.length, 2, "one morning push");
  const mm = received[1].body, mAs = mm.subarray(21, 21 + mm[20]), mCt = mm.subarray(21 + mm[20]), mSalt = mm.subarray(0, 16);
  const mIkm = Buffer.from(hkdfSync("sha256", ecdh.computeSecret(mAs), authSecret, Buffer.concat([Buffer.from("WebPush: info\0"), pub, mAs]), 32));
  const md = createDecipheriv("aes-128-gcm", Buffer.from(hkdfSync("sha256", mIkm, mSalt, "Content-Encoding: aes128gcm\0", 16)), Buffer.from(hkdfSync("sha256", mIkm, mSalt, "Content-Encoding: nonce\0", 12)));
  md.setAuthTag(mCt.subarray(-16));
  const mPlain = Buffer.concat([md.update(mCt.subarray(0, -16)), md.final()]).toString().replace(/\x02$/, "");
  assert.deepEqual(JSON.parse(mPlain), { title: "today", body: "good morning. 2 to do, 2 highlights.", url: "/today" });
  await cron();
  await new Promise((r) => setTimeout(r, 1000));
  assert.equal(received.length, 2, "morning push not repeated the same day");
  console.log("today-page ok:", mPlain);

  // Intent (keep jots and ticks safe when the network fails), in headless Chromium: jot opens offline, a jot saved
  // offline sends when the network returns, a refused share stays in the box, and a tick that fails to save is undone.
  const browser = await chromium.launch();
  try {
    const ctx = await browser.newContext();
    await ctx.addInitScript((k) => localStorage.setItem("qd-key", k), key);
    const page = await ctx.newPage();
    page.setDefaultTimeout(5000);
    const statusIs = (text) => page.waitForFunction((t) => document.getElementById("status").textContent === t, text);
    const texts = async () => { const l = await (await fetch(BASE + "/api/dumps", { headers: auth })).json(); return [...l.tonight, ...l.later].map((x) => x.text); };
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
    await page.goto(BASE + "/today");
    await page.waitForSelector("#routine input");
    await ctx.setOffline(true);
    await page.click("#routine input");
    await statusIs("not saved. try again.");
    assert.equal(await page.isChecked("#routine input"), false, "a tick that fails to save is undone");
    await page.reload();
    await statusIs("could not load today.");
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
    await app.waitForSelector("#ready:not([hidden]), #backtap:not([hidden])");
    if (await app.isVisible("#ready")) await app.dblclick("#skip");
    await app.waitForSelector("#backtap:not([hidden]) #done:not([hidden])");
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
  stop(); fake.close();
}
process.exit(0);
