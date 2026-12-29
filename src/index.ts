import { later, isBackTonight, type Rung } from "./ladder";
import { reviewDue, reviewBody } from "./remind";
import { sendPush, vapidPublicKey, b64u } from "./push";

interface Env {
  DB: D1Database; ASSETS: Fetcher;
  ADMIN_TOKEN: string; VAPID_JWK: string; VAPID_SUBJECT?: string;
}
interface Device { id: number; tz: string; review_time: string; last_review_date: string | null }
interface Dump extends Rung { id: number; text: string; mime: string | null; created_at: number }

const MAX_IMAGE = 1_500_000; // D1 rows stop at 2 MB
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
  return env.DB.prepare("SELECT id, tz, review_time, last_review_date FROM devices WHERE key_hash = ?")
    .bind(await sha256(key)).first<Device>();
}

const COLS = "id, text, mime, status, rung, due_at, created_at, image IS NOT NULL AS has_image";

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
  const r = await env.DB.prepare("INSERT INTO dumps (text, image, mime, created_at) VALUES (?, ?, ?, ?) RETURNING id")
    // D1 stores a BLOB only when bound as a plain number array; an ArrayBuffer is stringified.
    .bind(text, image && Array.from(new Uint8Array(image)), image ? type : null, Date.now()).first<{ id: number }>();
  return json({ id: r!.id }, 201);
}

async function mutate(env: Env, id: number, action: string): Promise<Response> {
  const row = await env.DB.prepare("SELECT rung FROM dumps WHERE id = ?").bind(id).first<{ rung: number }>();
  if (!row) return err(404, "No such dump");
  if (action === "done") {
    await env.DB.prepare("UPDATE dumps SET status = 'done', due_at = NULL WHERE id = ?").bind(id).run();
  } else {
    const n = later(Date.now(), row.rung);
    await env.DB.prepare("UPDATE dumps SET status = ?, rung = ?, due_at = ? WHERE id = ?").bind(n.status, n.rung, n.due_at, id).run();
  }
  return json({ ok: true });
}

async function api(req: Request, env: Env, url: URL): Promise<Response> {
  const path = url.pathname;
  const method = req.method;

  if (path === "/api/admin/setup-link" && method === "POST") {
    if (!env.ADMIN_TOKEN || bearer(req) !== env.ADMIN_TOKEN) return err(401, "Unauthorized");
    const token = randomToken();
    await env.DB.prepare("INSERT INTO setup_links (token_hash, expires_at) VALUES (?, ?)")
      .bind(await sha256(token), Date.now() + 3_600_000).run();
    return json({ url: `${url.origin}/setup?t=${token}`, expires_in_minutes: 60 });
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

  if (path === "/api/dumps" && method === "GET") return json(await listDumps(env));
  if (path === "/api/dumps" && method === "POST") return createDump(req, env);
  if (path === "/api/config" && method === "GET") {
    return json({ vapid: vapidPublicKey(env.VAPID_JWK), tz: dev.tz, review_time: dev.review_time });
  }
  if (path === "/api/me" && method === "POST") {
    const b = (await req.json().catch(() => ({}))) as { tz?: string; review_time?: string };
    const time = /^([01]\d|2[0-3]):[0-5]\d$/.test(b.review_time ?? "") ? b.review_time! : dev.review_time;
    await env.DB.prepare("UPDATE devices SET tz = ?, review_time = ? WHERE id = ?").bind(b.tz || dev.tz, time, dev.id).run();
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
      const r = await env.DB.prepare("SELECT image, mime FROM dumps WHERE id = ?").bind(id).first<{ image: number[] | null; mime: string }>();
      return r?.image ? new Response(Uint8Array.from(r.image), { headers: { "Content-Type": r.mime, "Cache-Control": "private, max-age=31536000" } }) : err(404, "No image");
    }
    if ((m[2] === "done" || m[2] === "later") && method === "POST") return mutate(env, id, m[2]);
  }
  return err(404, "Not found");
}

export async function runReviews(env: Env, now = Date.now()): Promise<number> {
  const { results: devices } = await env.DB.prepare("SELECT id, tz, review_time, last_review_date FROM devices").all<Device>();
  let sent = 0;
  for (const d of devices) {
    const date = reviewDue(d, now);
    if (!date) continue;
    await env.DB.prepare("UPDATE devices SET last_review_date = ? WHERE id = ?").bind(date, d.id).run();
    const { results } = await env.DB.prepare("SELECT status, rung, due_at FROM dumps WHERE status = 'open'").all<Rung>();
    const tonight = results.filter((r) => r.rung === 0).length;
    const due = results.filter((r) => r.rung > 0 && isBackTonight(r, now)).length;
    if (!tonight && !due) continue;
    const { results: subs } = await env.DB.prepare("SELECT endpoint, p256dh, auth FROM push_subs WHERE device_id = ?").bind(d.id).all<{ endpoint: string; p256dh: string; auth: string }>();
    for (const s of subs) {
      const status = await sendPush(s, { title: "Back tonight", body: reviewBody(tonight, due) }, env.VAPID_JWK, env.VAPID_SUBJECT ?? "mailto:admin@example.com").catch(() => 0);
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
    if (url.pathname === "/setup") return env.ASSETS.fetch(new URL("/setup.html", url));
    return env.ASSETS.fetch(req);
  },
  async scheduled(_e: ScheduledController, env: Env, ctx: ExecutionContext) {
    ctx.waitUntil(runReviews(env));
  },
};
