import { localClock } from "./remind";
import { TZ, addDays, type Highlight } from "./today";

export interface Item { title: string; url: string; at?: number }
type Kind = "rss" | "papers" | "market";
export interface Source { section: string; name: string; kind: Kind; url: string; days?: number; strip?: string; items?: number }

/** Edit here. Sections show in order of first appearance, and each source's items are looked at in list order. */
export const SOURCES: Source[] = [
  { section: "ml research", name: "deepmind", kind: "rss", url: "https://deepmind.google/blog/rss.xml", days: 3 },
  { section: "ml research", name: "openai", kind: "rss", url: "https://openai.com/news/rss.xml", days: 3 },
  { section: "ml research", name: "bair", kind: "rss", url: "https://bair.berkeley.edu/blog/feed.xml", days: 3 },
  // The default feed is 280 KB, over the read cap, so ask for 20 papers and rank them here.
  { section: "ml research", name: "hugging face papers", kind: "papers", url: "https://huggingface.co/api/daily_papers?limit=20" },
  { section: "ml blogs", name: "kun chen", kind: "rss", url: "https://blog.kunchenguid.com/feed", days: 7 },
  { section: "ml blogs", name: "vlad feinberg", kind: "rss", url: "https://vladfeinberg.com/feed.xml", days: 7 },
  { section: "ml blogs", name: "sander dieleman", kind: "rss", url: "https://sander.ai/feed.xml", days: 7 },
  { section: "ml blogs", name: "karpathy", kind: "rss", url: "https://karpathy.bearblog.dev/feed/", days: 7 },
  { section: "ml blogs", name: "karpathy long-form", kind: "rss", url: "https://karpathy.github.io/feed.xml", days: 7 },
  { section: "finance", name: "s&p 500", kind: "market", url: "https://query1.finance.yahoo.com/v8/finance/chart/%5EGSPC?range=5d&interval=1d" },
  { section: "finance", name: "cnbc markets", kind: "rss", url: "https://search.cnbc.com/rs/search/combinedcms/view.xml?partnerId=wrss01&id=15839069", days: 2 },
  { section: "finance", name: "federal reserve", kind: "rss", url: "https://www.federalreserve.gov/feeds/press_all.xml", days: 3 },
  // Yahoo Finance has no feed, so Google News search limited to its US markets pages stands in.
  // Google News lists up to 100 items by relevance, not date, so all of them are read to find the newest.
  { section: "finance", name: "yahoo finance", kind: "rss", url: "https://news.google.com/rss/search?q=when:1d+site:finance.yahoo.com/markets&hl=en-US&gl=US&ceid=US:en", days: 2, strip: " - Yahoo Finance", items: 100 },
  { section: "news", name: "ap", kind: "rss", url: "https://news.google.com/rss/search?q=when:1d+site:apnews.com/article&hl=en-US&gl=US&ceid=US:en", days: 2, strip: " - AP News", items: 100 },
  { section: "harvard crimson", name: "the crimson", kind: "rss", url: "https://www.thecrimson.com/feeds/section/news/", days: 2 },
];
export const WEATHER_URL = "https://api.weather.gov/points/42.3736,-71.1097";
export const PER_SECTION = 3;
export const SEEN_DAYS = 7;
/** First cron tick at or after this local time (America/New_York) builds the day's digest. */
export const BUILD_AT = 6 * 60 + 45;
/**
 * The digest's own Cron Trigger in wrangler.toml, every minute from :45 to :59. Its first tick lands on BUILD_AT in both EST and EDT.
 * Each tick reads one source, which keeps each invocation's CPU time small for the Workers Free 10 ms limit.
 * The 15 ticks fit 15 sources, so the digest is ready before the 7:15 AM push. Sources past 15 finish at the next hour's ticks.
 */
export const DIGEST_CRON = "45-59 * * * *";
export const MAX_BYTES = 256 * 1024;
/**
 * Items read from the top of a feed, which lists newest first. A section shows PER_SECTION links a day, so 20 cover several days of one source.
 * Stopping there keeps a long feed's parse CPU small: OpenAI's lists over 400 items.
 */
export const MAX_ITEMS = 20;
const DAY = 86_400_000;

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };

/** Element text with CDATA unwrapped, entities decoded, tags dropped and whitespace collapsed. */
function clean(raw: string): string {
  const text = raw.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/&(?:#(\d+)|#x([\da-f]+)|(\w+));/gi, (m, d, h, n) => (d ? String.fromCodePoint(+d) : h ? String.fromCodePoint(parseInt(h, 16)) : ENTITIES[n.toLowerCase()] ?? m));
  return text.replace(/<[^>]*>/g, "").replace(/\s+/g, " ").trim();
}

/** Index of the next `<tag>` or `<tag attrs>` at or after `from`, or -1. Plain indexOf scans keep the CPU low on large feeds. */
function openTag(s: string, tag: string, from = 0): number {
  for (let i = from; (i = s.indexOf("<" + tag, i)) !== -1; i += tag.length + 1) {
    const c = s.charCodeAt(i + tag.length + 1);
    if (c === 62 || c <= 32) return i;
  }
  return -1;
}

/** Text of the first `<tag>` element. */
function field(block: string, tag: string): string | undefined {
  const i = openTag(block, tag);
  if (i === -1) return;
  const start = block.indexOf(">", i) + 1, end = block.indexOf(`</${tag}>`, start);
  return start && end !== -1 ? clean(block.slice(start, end)) : undefined;
}

function linkOf(block: string): string | undefined {
  const rss = field(block, "link");
  if (rss) return rss;
  for (let i = 0; (i = openTag(block, "link", i)) !== -1; i++) {
    const attrs = block.slice(i, block.indexOf(">", i));
    const rel = /\brel="([^"]*)"/.exec(attrs)?.[1], href = /\bhref="([^"]*)"/.exec(attrs)?.[1];
    if (href && (!rel || rel === "alternate")) return clean(href);
  }
}

const DATES = ["pubDate", "published", "dc:date", "updated"];

/** The first `limit` items of an RSS or Atom document, in document order. An item cut off by the read cap has no closing tag and is skipped. */
export function parseFeed(xml: string, limit = MAX_ITEMS): Item[] {
  const items: Item[] = [];
  const e = openTag(xml, "entry"), r = openTag(xml, "item");
  const tag = e !== -1 && (r === -1 || e < r) ? "entry" : "item", close = `</${tag}>`;
  for (let i = tag === "entry" ? e : r; i !== -1 && items.length < limit; ) {
    const end = xml.indexOf(close, i);
    if (end === -1) break;
    const block = xml.slice(i, end);
    i = openTag(xml, tag, end);
    const title = field(block, "title"), url = linkOf(block);
    if (!title || !url || !/^https?:\/\//.test(url)) continue;
    let date: string | undefined;
    for (const t of DATES) if ((date = field(block, t))) break;
    const at = Date.parse(date ?? "");
    items.push({ title, url, ...(Number.isNaN(at) ? {} : { at }) });
  }
  return items;
}

type Fetcher = (url: string, init?: RequestInit) => Promise<Response>;

/** Response text, reading at most MAX_BYTES. */
async function readText(res: Response): Promise<string> {
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const reader = res.body!.getReader(), dec = new TextDecoder();
  let text = "", n = 0;
  while (n < MAX_BYTES) {
    const { done, value } = await reader.read();
    if (done) break;
    const chunk = value.subarray(0, MAX_BYTES - n);
    n += chunk.length;
    text += dec.decode(chunk, { stream: true });
  }
  await reader.cancel();
  return text;
}

const get = async (f: Fetcher, url: string, accept = "*/*") =>
  readText(await f(url, { headers: { "User-Agent": "Mozilla/5.0 (compatible; jot-digest)", Accept: accept }, signal: AbortSignal.timeout(8000) }));

/** Newest first. Undated items count as new, and keep feed order. */
function fresh(items: Item[], now: number, days: number): Item[] {
  return items.filter((i) => (i.at ?? now) >= now - days * DAY).sort((a, b) => (b.at ?? now) - (a.at ?? now));
}

export async function fetchSource(s: Source, now: number, f: Fetcher): Promise<Item[]> {
  const body = await get(f, s.url);
  if (s.kind === "papers") {
    const papers = (JSON.parse(body) as { paper: { id: string; title: string; upvotes: number } }[]).map((x) => x.paper);
    return papers.sort((a, b) => b.upvotes - a.upvotes).map((p) => ({ title: p.title.replace(/\s+/g, " ").trim(), url: `https://www.alphaxiv.org/abs/${p.id}` }));
  }
  if (s.kind === "market") {
    const r = JSON.parse(body).chart.result[0];
    const closes = (r.indicators.quote[0].close as (number | null)[]).filter((c) => c !== null) as number[];
    const price: number = r.meta.regularMarketPrice, prev = closes.at(-2);
    // toLocaleString would load Intl, which costs more CPU on a cold start than the rest of the build.
    let line = `${s.name}: ${price.toFixed(2).replace(/\B(?=(\d{3})+\.)/g, ",")}`;
    if (prev) {
      const d = price - prev;
      line += `, ${d >= 0 ? "up" : "down"} ${((Math.abs(d) / prev) * 100).toFixed(2)}% (${d >= 0 ? "+" : "-"}${Math.abs(d).toFixed(2)})`;
    }
    return [{ title: line, url: "https://finance.yahoo.com/quote/%5EGSPC" }];
  }
  const items = parseFeed(body, s.items).map((i) => (s.strip && i.title.endsWith(s.strip) ? { ...i, title: i.title.slice(0, -s.strip.length) } : i));
  return fresh(items, now, s.days ?? 2);
}

/** First forecast period of the Cambridge, MA grid point, e.g. "30°F, mostly cloudy". */
export async function fetchWeather(f: Fetcher): Promise<string> {
  const point = JSON.parse(await get(f, WEATHER_URL, "application/geo+json"));
  const p = JSON.parse(await get(f, point.properties.forecast, "application/geo+json")).properties.periods[0];
  return `${p.temperature}°${p.temperatureUnit}, ${String(p.shortForecast).toLowerCase()}`;
}

const key = (s: string) => s.trim().toLowerCase();

/** Round-robin over the sources: each round takes every source's newest unseen item, until `limit` links. */
export function pick(lists: Item[][], seen: Set<string>, limit: number): Item[] {
  const queues = lists.map((l) => [...l]);
  const out: Item[] = [];
  while (out.length < limit && queues.some((q) => q.length)) {
    for (const q of queues) {
      while (q.length && out.length < limit) {
        const i = q.shift()!;
        if (seen.has(key(i.url)) || seen.has(key(i.title))) continue;
        seen.add(key(i.url)); seen.add(key(i.title));
        out.push(i);
        break;
      }
    }
  }
  return out;
}

/** Each section's links, from the sources' stored items in list order. A source stored as null failed and is skipped. */
function assemble(parts: Map<string, Item[] | null>, seen: Set<string>): Highlight[] {
  const highlights: Highlight[] = [];
  for (const section of new Set(SOURCES.map((s) => s.section))) {
    const lists = SOURCES.filter((s) => s.section === section).map((s) => parts.get(s.name)).filter((l): l is Item[] => !!l);
    for (const i of pick(lists, seen, PER_SECTION)) highlights.push({ section, title: i.title, url: i.url });
  }
  return highlights;
}

/** Titles and urls shown during the last SEEN_DAYS days. */
export async function seenKeys(db: D1Database, today: string): Promise<Set<string>> {
  const { results } = await db.prepare("SELECT highlights FROM digests WHERE day >= ?").bind(addDays(today, -SEEN_DAYS)).all<{ highlights: string }>();
  return new Set(results.flatMap((r) => (JSON.parse(r.highlights) as Highlight[]).flatMap((h) => [key(h.url), key(h.title)])));
}

export const digestDue = (now: number, hasRow: boolean): boolean => !hasRow && localClock(now, TZ).minutes >= BUILD_AT;

/**
 * Cron step, from BUILD_AT until today's row exists. Each tick reads the next source not yet stored in digest_parts, so no invocation parses more than one feed.
 * The tick that stores the last source adds the weather and writes the row. Returns whether it stored one.
 */
export async function runDigest(env: { DB: D1Database }, now = Date.now(), f: Fetcher = fetch): Promise<boolean> {
  const date = localClock(now, TZ).date;
  const row = await env.DB.prepare("SELECT 1 FROM digests WHERE day = ?").bind(date).first();
  if (!digestDue(now, !!row)) return false;
  const { results } = await env.DB.prepare("SELECT source, items FROM digest_parts WHERE day = ?").bind(date).all<{ source: string; items: string | null }>();
  const parts = new Map(results.map((r) => [r.source, r.items === null ? null : (JSON.parse(r.items) as Item[])]));
  const todo = SOURCES.filter((s) => !parts.has(s.name));
  if (todo.length) {
    const s = todo[0];
    const items = await fetchSource(s, now, f).catch((e) => (console.error(`digest: ${s.name} failed`, String(e)), null));
    await env.DB.prepare("INSERT OR IGNORE INTO digest_parts (day, source, items) VALUES (?, ?, ?)").bind(date, s.name, items && JSON.stringify(items)).run();
    if (todo.length > 1) return false;
    parts.set(s.name, items);
  }
  const weather = await fetchWeather(f).catch((e) => (console.error("digest: weather failed", String(e)), null));
  // Older days go too, in case a day's build never finished. With no source answered, the next hour starts over from the first source, since weather alone is no digest.
  await env.DB.prepare("DELETE FROM digest_parts WHERE day <= ?").bind(date).run();
  if (![...parts.values()].some(Boolean)) return false;
  await env.DB.prepare("INSERT OR IGNORE INTO digests (day, weather, highlights, received_at) VALUES (?, ?, ?, ?)")
    .bind(date, weather ?? "", JSON.stringify(assemble(parts, await seenKeys(env.DB, date))), now).run();
  return true;
}
