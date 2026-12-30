import { localClock } from "./remind";
import { TZ, addDays, type Highlight } from "./today";

export interface Item { title: string; url: string; at?: number }
type Kind = "rss" | "papers" | "market";
export interface Source { section: string; name: string; kind: Kind; url: string; days?: number; strip?: string }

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
  { section: "finance", name: "yahoo finance", kind: "rss", url: "https://news.google.com/rss/search?q=when:1d+site:finance.yahoo.com/markets&hl=en-US&gl=US&ceid=US:en", days: 2, strip: " - Yahoo Finance" },
  { section: "news", name: "ap", kind: "rss", url: "https://news.google.com/rss/search?q=when:1d+site:apnews.com/article&hl=en-US&gl=US&ceid=US:en", days: 2, strip: " - AP News" },
  { section: "harvard crimson", name: "the crimson", kind: "rss", url: "https://www.thecrimson.com/feeds/section/news/", days: 2 },
];
export const WEATHER_URL = "https://api.weather.gov/points/42.3736,-71.1097";
export const PER_SECTION = 3;
export const SEEN_DAYS = 7;
/** First cron tick at or after this local time (America/New_York) builds the day's digest. */
export const BUILD_AT = 6 * 60 + 45;
/**
 * The digest's own Cron Trigger in wrangler.toml. A build Cloudflare stops for CPU then ends only its own invocation, never the pushes'.
 * Hourly at :45 lands on BUILD_AT in both EST and EDT.
 */
export const DIGEST_CRON = "45 * * * *";
export const MAX_BYTES = 256 * 1024;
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

/** Items of an RSS or Atom document, in document order. An item cut off by the read cap has no closing tag and is skipped. */
export function parseFeed(xml: string): Item[] {
  const items: Item[] = [];
  const e = openTag(xml, "entry"), r = openTag(xml, "item");
  const tag = e !== -1 && (r === -1 || e < r) ? "entry" : "item", close = `</${tag}>`;
  for (let i = tag === "entry" ? e : r; i !== -1; ) {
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
  const items = parseFeed(body).map((i) => (s.strip && i.title.endsWith(s.strip) ? { ...i, title: i.title.slice(0, -s.strip.length) } : i));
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

/** Null when no source answered at all, so the next tick retries. */
export async function buildDigest(now: number, seen: Set<string>, f: Fetcher = fetch, sources = SOURCES) {
  const [weather, ...results] = await Promise.allSettled([fetchWeather(f), ...sources.map((s) => fetchSource(s, now, f))]);
  const log = (name: string, r: PromiseSettledResult<unknown>) => r.status === "rejected" && console.error(`digest: ${name} failed`, String(r.reason));
  log("weather", weather);
  sources.forEach((s, i) => log(s.name, results[i]));
  if (![weather, ...results].some((r) => r.status === "fulfilled")) return null;

  const highlights: Highlight[] = [];
  for (const section of new Set(sources.map((s) => s.section))) {
    const lists = sources.flatMap((s, i) => (s.section === section && results[i].status === "fulfilled" ? [(results[i] as PromiseFulfilledResult<Item[]>).value] : []));
    for (const i of pick(lists, seen, PER_SECTION)) highlights.push({ section, title: i.title, url: i.url });
  }
  return { weather: weather.status === "fulfilled" ? weather.value : "", highlights };
}

/** Titles and urls shown during the last SEEN_DAYS days. */
export async function seenKeys(db: D1Database, today: string): Promise<Set<string>> {
  const { results } = await db.prepare("SELECT highlights FROM digests WHERE day >= ?").bind(addDays(today, -SEEN_DAYS)).all<{ highlights: string }>();
  return new Set(results.flatMap((r) => (JSON.parse(r.highlights) as Highlight[]).flatMap((h) => [key(h.url), key(h.title)])));
}

export const digestDue = (now: number, hasRow: boolean): boolean => !hasRow && localClock(now, TZ).minutes >= BUILD_AT;

/** Cron step: builds today's digest at the first tick from BUILD_AT with no row yet. Returns whether it stored one. */
export async function runDigest(env: { DB: D1Database }, now = Date.now(), f: Fetcher = fetch): Promise<boolean> {
  const date = localClock(now, TZ).date;
  const row = await env.DB.prepare("SELECT 1 FROM digests WHERE day = ?").bind(date).first();
  if (!digestDue(now, !!row)) return false;
  const d = await buildDigest(now, await seenKeys(env.DB, date), f);
  if (!d) return false;
  await env.DB.prepare("INSERT OR IGNORE INTO digests (day, weather, highlights, received_at) VALUES (?, ?, ?, ?)")
    .bind(date, d.weather, JSON.stringify(d.highlights), now).run();
  return true;
}
