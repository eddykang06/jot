import { isBackTonight, type Rung } from "./ladder";
import { markDone, markLater, readImage, type Env } from "./jots";

export { Inbox } from "./inbox";

interface Device { id: number }
interface Dump extends Rung { id: number; text: string; mime: string | null; created_at: number }

// Clients shrink a screenshot to about 200 KB. The cap stops a raw upload from eating KV's free 1 GB.
const MAX_IMAGE = 1_500_000;
// A day, so a link sent to someone still works when they get to it. It works once.
const LINK_TTL = 24 * 3_600_000;
const b64u = (b: ArrayBuffer | Uint8Array): string => {
  const u = b instanceof Uint8Array ? b : new Uint8Array(b);
  let s = "";
  for (const c of u) s += String.fromCharCode(c);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
};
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
  return env.DB.prepare("SELECT id FROM devices WHERE key_hash = ?")
    .bind(await sha256(key)).first<Device>();
}

const COLS = "id, text, mime, status, rung, due_at, created_at, mime IS NOT NULL AS has_image";

// Jots that are not back tonight: northstar's plan shows those.
async function listDumps(env: Env) {
  const now = Date.now();
  const { results } = await env.DB.prepare(
    `SELECT ${COLS} FROM dumps WHERE status != 'done' ORDER BY created_at DESC LIMIT 500`,
  ).all<Dump & { has_image: number }>();
  return { later: results.filter((d) => !isBackTonight(d, now)) };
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

async function mutate(req: Request, env: Env, id: number, action: string): Promise<Response> {
  let moved;
  if (action === "done") moved = await markDone(env, id);
  else {
    const { rung } = (await req.json().catch(() => ({}))) as { rung?: unknown };
    if (!Number.isInteger(rung)) return err(400, "Send the rung the jot is on");
    moved = await markLater(env, id, rung as number);
  }
  return moved === "ok" ? json({ ok: true }) : moved === "moved" ? err(409, "Jot already moved") : err(404, "No such dump");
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

  if (!(await authDevice(req, env))) return err(401, "Unauthorized");

  if (path === "/api/setup-link" && method === "POST") return json(await newLink(env, url.origin));
  if (path === "/api/dumps" && method === "GET") return json(await listDumps(env));
  if (path === "/api/dumps" && method === "POST") return createDump(req, env);

  const m = /^\/api\/dumps\/(\d+)(?:\/(image|done|later))?$/.exec(path);
  if (m) {
    const id = Number(m[1]);
    if (m[2] === "image" && method === "GET") {
      const image = await readImage(env, id);
      return image ? new Response(image.stream, { headers: { "Content-Type": image.mime, "Cache-Control": "private, max-age=31536000" } }) : err(404, "No image");
    }
    if ((m[2] === "done" || m[2] === "later") && method === "POST") return mutate(req, env, id, m[2]);
  }
  return err(404, "Not found");
}

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const url = new URL(req.url);
    if (url.pathname.startsWith("/api/")) return api(req, env, url);
    if (url.pathname === "/today") return Response.redirect(env.NORTHSTAR_URL, 302);
    const token = url.searchParams.get("t");
    if (token && (url.pathname === "/setup" || url.pathname === "/manifest.webmanifest")) return withSetupToken(req, env, url, token);
    return env.ASSETS.fetch(req);
  },
};
