// End-to-end run against `wrangler dev` with a local D1: node scripts/e2e.mjs
import { spawn, execSync } from "node:child_process";
import { createServer } from "node:http";
import { webcrypto as c, createECDH, hkdfSync, createDecipheriv, randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import assert from "node:assert/strict";

const PORT = 8799, BASE = `http://127.0.0.1:${PORT}`, ADMIN = "admin-" + randomBytes(8).toString("hex"), DIGEST = "digest-" + randomBytes(8).toString("hex");
const jwk = JSON.stringify(await c.subtle.exportKey("jwk", (await c.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign"])).privateKey));
// Everything runs in a temporary folder and passes values as flags, so a developer's .dev.vars and local D1 stay untouched.
const state = mkdtempSync(join(tmpdir(), "qd-e2e-"));
const vars = ["--var", `ADMIN_TOKEN:${ADMIN}`, "--var", `DIGEST_TOKEN:${DIGEST}`, "--var", `VAPID_JWK:${jwk}`, "--var", "VAPID_SUBJECT:mailto:test@example.com"];
execSync(`npx wrangler d1 migrations apply quick-dump --local --persist-to ${state}`, { stdio: "ignore" });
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
  assert.match(await page.text(), /Dump setup/);
  assert.equal((await fetch(BASE + "/", { redirect: "manual" })).status, 200);

  // setup-key
  assert.equal((await post("/api/admin/setup-link", "", { Authorization: "Bearer nope" })).status, 401);
  const sl = await post("/api/admin/setup-link", "", { Authorization: `Bearer ${ADMIN}` });
  const { url, error } = await sl.json();
  assert.ok(url, `setup-link: ${sl.status} ${error}`);
  const token = new URL(url).searchParams.get("t");
  const tz = "America/New_York";
  const setup = await post("/api/setup", JSON.stringify({ token, name: "e2e", tz }));
  assert.equal(setup.status, 200);
  const { key } = await setup.json();
  assert.ok(key.length >= 40);
  assert.equal((await post("/api/setup", JSON.stringify({ token, name: "again", tz }))).status, 410, "setup link is one-time");
  const auth = { Authorization: `Bearer ${key}` };
  assert.equal((await fetch(BASE + "/api/dumps", { headers: { Authorization: "Bearer wrong" } })).status, 401);
  console.log("setup-key ok");

  // save-text-fast
  const t0 = performance.now();
  const r = await post("/api/dumps", "check the flight price again", { ...auth, "Content-Type": "text/plain" });
  const ms = performance.now() - t0;
  assert.equal(r.status, 201);
  assert.ok(ms < 1000, `save took ${ms} ms`);
  console.log(`save-text ok in ${Math.round(ms)} ms`);
  assert.equal((await post("/api/dumps", "  ", { ...auth, "Content-Type": "text/plain" })).status, 400);
  const png = Buffer.alloc(1_600_000, 1);
  assert.equal((await post("/api/dumps", png, { ...auth, "Content-Type": "image/jpeg" })).status, 413);
  const img = Buffer.from("/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=", "base64");
  const ir = await post("/api/dumps", img, { ...auth, "Content-Type": "image/jpeg", "X-Text": encodeURIComponent("receipt") });
  assert.equal(ir.status, 201);
  const { id: imgId } = await ir.json();
  const got = await fetch(`${BASE}/api/dumps/${imgId}/image`, { headers: auth });
  assert.deepEqual(Buffer.from(await got.arrayBuffer()), img);
  let list = await (await fetch(BASE + "/api/dumps", { headers: auth })).json();
  assert.equal(list.tonight.length, 2);
  assert.equal(list.later.length, 0);

  // ladder + done
  const text = list.tonight.find((d) => d.text.startsWith("check"));
  await post(`/api/dumps/${text.id}/later`, "", auth);
  list = await (await fetch(BASE + "/api/dumps", { headers: auth })).json();
  const d1 = list.later[0];
  assert.equal(d1.rung, 1);
  assert.ok(Math.abs(d1.due_at - (Date.now() + 7 * 86400e3)) < 60e3);
  await post(`/api/dumps/${text.id}/later`, "", auth);
  await post(`/api/dumps/${text.id}/later`, "", auth);
  list = await (await fetch(BASE + "/api/dumps", { headers: auth })).json();
  assert.equal(list.later[0].status, "someday");
  await post(`/api/dumps/${imgId}/done`, "", auth);
  list = await (await fetch(BASE + "/api/dumps", { headers: auth })).json();
  assert.equal(list.tonight.length, 0);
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
  assert.deepEqual(JSON.parse(plain), { title: "Back tonight", body: "1 to look at" });
  await cron();
  await new Promise((r) => setTimeout(r, 1000));
  assert.equal(received.length, 1, "not repeated the same local day");
  console.log("evening-review ok:", plain);

  // today-page: check-offs, streak, digest under its own token, morning push
  const getToday = async () => (await fetch(BASE + "/api/today", { headers: auth })).json();
  assert.equal((await fetch(BASE + "/api/today")).status, 401);
  assert.equal((await fetch(BASE + "/today", { redirect: "manual" })).status, 200);
  let today = await getToday();
  assert.deepEqual(today.items.map((i) => i.label), ["Sip of cold water", "Skincare", "Read today's highlights", "Morning walk"]);
  assert.equal(today.digest, null);
  const digest = { day: today.day, weather: "34°F, clear", highlights: [
    { section: "News", title: "A headline", url: "https://example.com/a", why: "Why it matters" },
    { section: "Finance", title: "Another", url: "https://example.com/b" },
  ] };
  const put = (token, body) => fetch(BASE + "/api/today/digest", { method: "PUT", headers: { Authorization: `Bearer ${token}` }, body: JSON.stringify(body) });
  assert.equal((await put(ADMIN, digest)).status, 401, "ADMIN_TOKEN cannot put a digest");
  assert.equal((await put(key, digest)).status, 401, "a device key cannot put a digest");
  assert.equal((await put(DIGEST, { ...digest, day: "soon" })).status, 400);
  assert.equal((await put(DIGEST, digest)).status, 200);
  today = await getToday();
  assert.equal(today.digest.highlights.length, 2);
  assert.equal(today.items[3].sub, "Cambridge, MA: 34°F, clear");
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
  assert.deepEqual(JSON.parse(mPlain), { title: "Today", body: "Good morning. 2 to do, 2 highlights.", url: "/today" });
  await cron();
  await new Promise((r) => setTimeout(r, 1000));
  assert.equal(received.length, 2, "morning push not repeated the same day");
  console.log("today-page ok:", mPlain);
  console.log("E2E PASS");
} finally {
  stop(); fake.close();
}
process.exit(0);
