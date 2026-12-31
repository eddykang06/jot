import { later, isBackTonight, type Rung } from "./ladder";
import { dueDate, reviewDue, reviewBody, reviewCounts } from "./remind";
import { ROUTINE, buildToday, morningBody, todayDate, addDays, type Digest } from "./today";
import { DIGEST_CRON, runDigest } from "./digest";
import { sendPush, vapidPublicKey, b64u } from "./push";

interface Env {
  DB: D1Database; IMAGES: KVNamespace; ASSETS: Fetcher;
  ADMIN_TOKEN: string; VAPID_JWK: string; VAPID_SUBJECT?: string;
}
interface Device { id: number; tz: string; review_time: string; last_review_date: string | null; morning_time: string; last_morning_date: string | null }
interface Dump extends Rung { id: number; text: string; mime: string | null; created_at: number }

// Clients shrink a screenshot to about 200 KB. The cap stops a raw upload from eating KV's free 1 GB.
const MAX_IMAGE = 1_500_000;
// Seconds, KV's unit. A done jot is never shown again, but its image stays this long so a mistaken done can be undone by hand.
const DONE_IMAGE_TTL = 30 * 86_400;
// A day, so a link sent to someone still works when they get to it. It works once.
const LINK_TTL = 24 * 3_600_000;
const json = (body: unknown, status = 200) => Response.json(body, { status });
const err = (status: number, message: string) => json({ error: message }, status);

async function sha256(s: string): Promise<string> {
  return b64u(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)));
}
const randomToken = (): string => b64u(crypto.getRandomValues(new Uint8Array(32)));

function bearer(req: Request): string {
  return /^Bearer (.+)$/.exec(req.headers.get("Authorization") ?? "")?.[1] ?? "";
}

async function authDevice(req: Request, env: Env): Promise<Device | null> {
  const key = bearer(req);
  if (!key) return null;
  return env.DB.prepare("SELECT id, tz, review_time, last_review_date, morning_time, last_morning_date FROM devices WHERE key_hash = ?")
    .bind(await sha256(key)).first<Device>();
}

const COLS = "id, text, mime, status, rung, due_at, created_at, mime IS NOT NULL AS has_image";

async function listDumps(env: Env) {
  const now = Date.now();
  const { results } = await env.DB.prepare(
    `SELECT ${COLS} FROM dumps WHERE status != 'done' ORDER BY created_at DESC LIMIT 500`,
  ).all<Dump & { has_image: number }>();
  return {
    tonight: results.filter((d) => isBackTonight(d, now)),
    later: results.filter((d) => !isBackTonight(d, now)),
  };
}

async function todayState(env: Env, day = todayDate(Date.now())) {
  const ids = ROUTINE.map((r) => r.id);
  const marks = ids.map(() => "?").join(",");
  const { results: checks } = await env.DB.prepare(`SELECT item FROM checks WHERE day = ? AND item IN (${marks})`).bind(day, ...ids).all<{ item: string }>();
  const { results: full } = await env.DB.prepare(
    `SELECT day FROM checks WHERE day >= ? AND item IN (${marks}) GROUP BY day HAVING COUNT(*) = ?`,
  ).bind(addDays(day, -400), ...ids, ids.length).all<{ day: string }>();
  const row = await env.DB.prepare("SELECT weather, highlights FROM digests WHERE day = ?").bind(day).first<{ weather: string; highlights: string }>();
  const digest: Digest | null = row && { weather: row.weather, highlights: JSON.parse(row.highlights) };
  return buildToday(day, new Set(checks.map((c) => c.item)), new Set(full.map((r) => r.day)), digest);
}

// The page draws the link's QR code itself: drawing it here took 12 to 30 ms of CPU, past the Workers Free limit of 10 ms.
const linkFor = (origin: string, token: string) => ({ url: `${origin}/setup?t=${token}`, expires_in_minutes: LINK_TTL / 60_000 });

async function newLink(env: Env, origin: string) {
  const token = randomToken();
  await env.DB.prepare("INSERT INTO setup_links (token_hash, expires_at) VALUES (?, ?)").bind(await sha256(token), Date.now() + LINK_TTL).run();
  return linkFor(origin, token);
}

/**
 * The installed app starts at its setup link, so it registers itself: iOS gives a Home Screen app storage apart
 * from Safari's. iOS starts the app at the page's own URL and Chrome at the manifest's start_url, so both carry the token.
 */
async function withSetupToken(req: Request, env: Env, url: URL, token: string): Promise<Response> {
  const start = `/setup?t=${encodeURIComponent(token)}`;
  if (url.pathname === "/manifest.webmanifest") {
    const manifest = await (await env.ASSETS.fetch(new URL("/manifest.webmanifest", url))).json<object>();
    return Response.json({ ...manifest, start_url: start }, { headers: { "Content-Type": "application/manifest+json" } });
  }
  return new HTMLRewriter()
    .on('link[rel="manifest"]', { element: (e) => { e.setAttribute("href", `/manifest.webmanifest?t=${encodeURIComponent(token)}`); } })
    .transform(await env.ASSETS.fetch(req));
}

async function createDump(req: Request, env: Env): Promise<Response> {
  const type = (req.headers.get("Content-Type") ?? "").split(";")[0].trim();
  let text = "";
  let image: ArrayBuffer | null = null;
  if (type.startsWith("image/")) {
    image = await req.arrayBuffer();
    text = decodeURIComponent(req.headers.get("X-Text") ?? "");
    if (image.byteLength === 0) return err(400, "Empty image");
    if (image.byteLength > MAX_IMAGE) return err(413, "Image over 1.5 MB; shrink it first");
  } else if (type === "application/json") {
    text = String(((await req.json().catch(() => ({}))) as { text?: unknown }).text ?? "");
  } else {
    text = await req.text();
  }
  text = text.trim().slice(0, 10_000);
  if (!text && !image) return err(400, "Nothing to save");
  const key = req.headers.get("Idempotency-Key")?.slice(0, 64) || null;
  // A repeat of a save, such as a second Enter or a retry after a lost answer, carries the same Idempotency-Key.
  // It inserts nothing and gets the first save's id, so only the first save writes the image or takes its row back out.
  const row = await env.DB.prepare(
    `INSERT INTO dumps (text, mime, created_at, idempotency_key) VALUES (?, ?, ?, ?)
     ON CONFLICT (idempotency_key) DO NOTHING RETURNING id`,
  ).bind(text, image ? type : null, Date.now(), key).first<{ id: number }>();
  if (!row) {
    const first = await env.DB.prepare("SELECT id FROM dumps WHERE idempotency_key = ?").bind(key).first<{ id: number }>();
    // No row left means the first save's image write failed and took its row back out.
    return first ? json({ id: first.id }, 201) : err(500, "Couldn't store the image");
  }
  // KV takes the bytes as they are. D1's binding would send each byte as a JSON number, far over the Free plan's 10 ms of CPU.
  if (image) {
    try {
      await env.IMAGES.put(String(row.id), image);
    } catch (e) {
      // The row came first for its id. Taking it back out keeps a jot from pointing at a missing image.
      console.error("image not stored", e);
      await env.DB.prepare("DELETE FROM dumps WHERE id = ?").bind(row.id).run();
      return err(500, "Couldn't store the image");
    }
  }
  return json({ id: row.id }, 201);
}

/**
 * Each move is one conditional write, so a double tap, a stale tab or a second device cannot move a jot twice
 * or reopen a done one. later applies only while the jot is still on the rung the client saw.
 */
async function mutate(req: Request, env: Env, id: number, action: string): Promise<Response> {
  let write: D1PreparedStatement;
  if (action === "done") {
    write = env.DB.prepare("UPDATE dumps SET status = 'done', due_at = NULL WHERE id = ? RETURNING mime").bind(id);
  } else {
    const { rung } = (await req.json().catch(() => ({}))) as { rung?: unknown };
    if (!Number.isInteger(rung)) return err(400, "Send the rung the jot is on");
    const n = later(Date.now(), rung as number);
    write = env.DB.prepare("UPDATE dumps SET status = ?, rung = ?, due_at = ? WHERE id = ? AND rung = ? AND status != 'done'")
      .bind(n.status, n.rung, n.due_at, id, rung);
  }
  const { meta, results } = await write.run<{ mime: string | null }>();
  if (!meta.changes) {
    return (await env.DB.prepare("SELECT 1 FROM dumps WHERE id = ?").bind(id).first()) ? err(409, "Jot already moved") : err(404, "No such dump");
  }
  // A done jot is never shown again. KV sets an expiry only on a write, so its image is written again with one.
  const image = results[0]?.mime && (await env.IMAGES.get(String(id), "arrayBuffer"));
  if (image) await env.IMAGES.put(String(id), image, { expirationTtl: DONE_IMAGE_TTL });
  return json({ ok: true });
}

async function api(req: Request, env: Env, url: URL): Promise<Response> {
  const path = url.pathname;
  const method = req.method;

  if (path === "/api/admin/setup-link" && method === "POST") {
    if (!env.ADMIN_TOKEN || bearer(req) !== env.ADMIN_TOKEN) return err(401, "Unauthorized");
    return json(await newLink(env, url.origin));
  }

  if (path === "/api/setup" && method === "GET") {
    const token = url.searchParams.get("t") ?? "";
    const live = await env.DB.prepare("SELECT 1 FROM setup_links WHERE token_hash = ? AND used_at IS NULL AND expires_at > ?")
      .bind(await sha256(token), Date.now()).first();
    return live ? json(linkFor(url.origin, token)) : err(410, "Setup link used or expired");
  }

  if (path === "/api/setup" && method === "POST") {
    const b = (await req.json().catch(() => ({}))) as { token?: string; name?: string; tz?: string };
    const hash = await sha256(String(b.token ?? ""));
    const used = await env.DB.prepare("UPDATE setup_links SET used_at = ? WHERE token_hash = ? AND used_at IS NULL AND expires_at > ?")
      .bind(Date.now(), hash, Date.now()).run();
    if (!used.meta.changes) return err(410, "Setup link used or expired");
    const key = randomToken();
    await env.DB.prepare("INSERT INTO devices (key_hash, name, tz, created_at) VALUES (?, ?, ?, ?)")
      .bind(await sha256(key), String(b.name ?? "device").slice(0, 40), String(b.tz ?? "UTC"), Date.now()).run();
    return json({ key });
  }

  const dev = await authDevice(req, env);
  if (!dev) return err(401, "Unauthorized");

  if (path === "/api/setup-link" && method === "POST") return json(await newLink(env, url.origin));
  if (path === "/api/dumps" && method === "GET") return json(await listDumps(env));
  if (path === "/api/dumps" && method === "POST") return createDump(req, env);
  if (path === "/api/today" && method === "GET") return json(await todayState(env));
  if (path === "/api/today/check" && method === "POST") {
    const b = (await req.json().catch(() => ({}))) as { item?: string; done?: boolean };
    if (!ROUTINE.some((r) => r.id === b.item)) return err(400, "Unknown item");
    const day = todayDate(Date.now());
    await (b.done
      ? env.DB.prepare("INSERT OR IGNORE INTO checks (day, item, checked_at) VALUES (?, ?, ?)").bind(day, b.item, Date.now())
      : env.DB.prepare("DELETE FROM checks WHERE day = ? AND item = ?").bind(day, b.item)).run();
    return json(await todayState(env, day));
  }
  if (path === "/api/config" && method === "GET") {
    return json({ vapid: vapidPublicKey(env.VAPID_JWK), tz: dev.tz, review_time: dev.review_time });
  }
  if (path === "/api/me" && method === "POST") {
    const b = (await req.json().catch(() => ({}))) as { tz?: string; review_time?: string; morning_time?: string };
    const valid = (t: string | undefined, old: string) => (/^([01]\d|2[0-3]):[0-5]\d$/.test(t ?? "") ? t! : old);
    await env.DB.prepare("UPDATE devices SET tz = ?, review_time = ?, morning_time = ? WHERE id = ?")
      .bind(b.tz || dev.tz, valid(b.review_time, dev.review_time), valid(b.morning_time, dev.morning_time), dev.id).run();
    return json({ ok: true });
  }
  if (path === "/api/push" && method === "POST") {
    const b = (await req.json().catch(() => ({}))) as { endpoint?: string; keys?: { p256dh?: string; auth?: string } };
    if (!b.endpoint || !b.keys?.p256dh || !b.keys.auth) return err(400, "Bad subscription");
    await env.DB.prepare("INSERT OR REPLACE INTO push_subs (endpoint, device_id, p256dh, auth) VALUES (?, ?, ?, ?)")
      .bind(b.endpoint, dev.id, b.keys.p256dh, b.keys.auth).run();
    return json({ ok: true });
  }

  const m = /^\/api\/dumps\/(\d+)(?:\/(image|done|later))?$/.exec(path);
  if (m) {
    const id = Number(m[1]);
    if (m[2] === "image" && method === "GET") {
      const [r, image] = await Promise.all([
        env.DB.prepare("SELECT mime FROM dumps WHERE id = ?").bind(id).first<{ mime: string | null }>(),
        env.IMAGES.get(String(id), "stream"),
      ]);
      return r?.mime && image ? new Response(image, { headers: { "Content-Type": r.mime, "Cache-Control": "private, max-age=31536000" } }) : err(404, "No image");
    }
    if ((m[2] === "done" || m[2] === "later") && method === "POST") return mutate(req, env, id, m[2]);
  }
  return err(404, "Not found");
}

export async function runReviews(env: Env, now = Date.now()): Promise<number> {
  const { results: devices } = await env.DB.prepare("SELECT id, tz, review_time, last_review_date, morning_time, last_morning_date FROM devices").all<Device>();
  let sent = 0;
  for (const d of devices) {
    const date = reviewDue(d, now);
    if (!date) continue;
    await env.DB.prepare("UPDATE devices SET last_review_date = ? WHERE id = ?").bind(date, d.id).run();
    const { results } = await env.DB.prepare("SELECT status, rung, due_at, created_at FROM dumps WHERE status = 'open'").all<Rung & { created_at: number }>();
    const { tonight, due } = reviewCounts(results, now);
    if (!tonight && !due) continue;
    const { results: subs } = await env.DB.prepare("SELECT endpoint, p256dh, auth FROM push_subs WHERE device_id = ?").bind(d.id).all<{ endpoint: string; p256dh: string; auth: string }>();
    for (const s of subs) {
      const status = await sendPush(s, { title: "back tonight", body: reviewBody(tonight, due) }, env.VAPID_JWK, env.VAPID_SUBJECT ?? "mailto:admin@example.com").catch((e) => { console.error("push failed", e); return 0; });
      if (status === 404 || status === 410) await env.DB.prepare("DELETE FROM push_subs WHERE endpoint = ?").bind(s.endpoint).run();
      else if (status >= 200 && status < 300) sent++;
    }
  }
  return sent;
}

/** Morning push: what is still unchecked today, opening /today. Skipped once everything is checked. */
export async function runMornings(env: Env, now = Date.now()): Promise<number> {
  const { results: devices } = await env.DB.prepare("SELECT id, tz, review_time, last_review_date, morning_time, last_morning_date FROM devices").all<Device>();
  let sent = 0;
  for (const d of devices) {
    const date = dueDate(d.tz, d.morning_time, d.last_morning_date, now);
    if (!date) continue;
    await env.DB.prepare("UPDATE devices SET last_morning_date = ? WHERE id = ?").bind(date, d.id).run();
    const today = await todayState(env, todayDate(now));
    const todo = today.items.filter((i) => !i.done).length;
    if (!todo) continue;
    const { results: subs } = await env.DB.prepare("SELECT endpoint, p256dh, auth FROM push_subs WHERE device_id = ?").bind(d.id).all<{ endpoint: string; p256dh: string; auth: string }>();
    for (const s of subs) {
      const status = await sendPush(s, { title: "today", body: morningBody(todo, today.digest ? today.digest.highlights.length : null), url: "/today" }, env.VAPID_JWK, env.VAPID_SUBJECT ?? "mailto:admin@example.com").catch((e) => { console.error("push failed", e); return 0; });
      if (status === 404 || status === 410) await env.DB.prepare("DELETE FROM push_subs WHERE endpoint = ?").bind(s.endpoint).run();
      else if (status >= 200 && status < 300) sent++;
    }
  }
  return sent;
}

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const url = new URL(req.url);
    if (url.pathname.startsWith("/api/")) return api(req, env, url);
    const token = url.searchParams.get("t");
    if (token && (url.pathname === "/setup" || url.pathname === "/manifest.webmanifest")) return withSetupToken(req, env, url, token);
    return env.ASSETS.fetch(req);
  },
  async scheduled(c: ScheduledController, env: Env, ctx: ExecutionContext) {
    ctx.waitUntil(c.cron === DIGEST_CRON
      ? runDigest(env).catch((e) => console.error("digest failed", e))
      : Promise.all([runReviews(env), runMornings(env)]));
  },
};
