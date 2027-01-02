import { later, type Rung } from "./ladder";

export interface Env {
  DB: D1Database; IMAGES: KVNamespace; ASSETS: Fetcher;
  ADMIN_TOKEN: string; NORTHSTAR_URL: string;
}

export interface Jot extends Rung {
  id: number; text: string; has_image: boolean; created_at: number;
  /** America/New_York date the jot belongs to: the capture day when new, the due day when laddered, null for someday. */
  day: string | null;
}
export type Moved = "ok" | "moved" | "missing";

// Seconds, KV's unit. A done jot is never shown again, but its image stays this long so a mistaken done can be undone by hand.
const DONE_IMAGE_TTL = 30 * 86_400;
const TZ = "America/New_York";
// One formatter for every row: building it per row costs CPU on a free plan that allows 10 ms a request.
const DAY = new Intl.DateTimeFormat("en-CA", { timeZone: TZ });
const dayOf = (ms: number): string => DAY.format(ms);

export const dayFor = (j: Rung & { created_at: number }): string | null =>
  j.status === "someday" ? null : dayOf(j.rung > 0 && j.due_at !== null ? j.due_at : j.created_at);

export async function openJots(env: Env): Promise<Jot[]> {
  const { results } = await env.DB.prepare(
    "SELECT id, text, status, rung, due_at, created_at, mime IS NOT NULL AS has_image FROM dumps WHERE status != 'done' ORDER BY created_at DESC",
  ).all<Omit<Jot, "day" | "has_image"> & { has_image: number }>();
  return results.map((r) => ({
    ...r,
    has_image: !!r.has_image,
    day: dayFor(r),
  }));
}

/**
 * Each move is one conditional write, so a double tap, a stale tab or a second device cannot move a jot twice
 * or reopen a done one. later applies only while the jot is still on the rung the client saw, and done only while it is not done.
 */
async function move(env: Env, id: number, write: D1PreparedStatement): Promise<{ moved: Moved; mime?: string | null }> {
  const { meta, results } = await write.run<{ mime: string | null }>();
  if (meta.changes) return { moved: "ok", mime: results[0]?.mime };
  return { moved: (await env.DB.prepare("SELECT 1 FROM dumps WHERE id = ?").bind(id).first()) ? "moved" : "missing" };
}

export async function markDone(env: Env, id: number): Promise<Moved> {
  const { moved, mime } = await move(env, id, env.DB.prepare("UPDATE dumps SET status = 'done', due_at = NULL WHERE id = ? AND status != 'done' RETURNING mime").bind(id));
  // KV sets an expiry only on a write, so the image is written again with one.
  const image = mime && (await env.IMAGES.get(String(id), "arrayBuffer"));
  if (image) await env.IMAGES.put(String(id), image, { expirationTtl: DONE_IMAGE_TTL });
  return moved;
}

export async function markLater(env: Env, id: number, rung: number): Promise<Moved> {
  const n = later(Date.now(), rung);
  return (await move(env, id,
    env.DB.prepare("UPDATE dumps SET status = ?, rung = ?, due_at = ? WHERE id = ? AND rung = ? AND status != 'done'").bind(n.status, n.rung, n.due_at, id, rung))).moved;
}

export async function readImage(env: Env, id: number): Promise<{ mime: string; stream: ReadableStream } | null> {
  const [r, stream] = await Promise.all([
    env.DB.prepare("SELECT mime FROM dumps WHERE id = ?").bind(id).first<{ mime: string | null }>(),
    env.IMAGES.get(String(id), "stream"),
  ]);
  return r?.mime && stream ? { mime: r.mime, stream } : null;
}
