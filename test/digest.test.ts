import { readFileSync, readdirSync } from "node:fs";
import { createRequire } from "node:module";
import { describe, expect, it, vi } from "vitest";
import { BUILD_AT, DIGEST_CRON, MAX_BYTES, MAX_ITEMS, PER_SECTION, SOURCES, digestDue, fetchSource, fetchWeather, parseFeed, pick, runDigest, WEATHER_URL } from "../src/digest";

// Fixtures are real responses saved on 2026-12-30 (feed heads trimmed to three items, bodies dropped).
// openai.xml keeps the first 21 items as of 2026-12-31, the first 3 unchanged since 2026-12-30. yahoo-gn.xml, saved 2026-12-31, keeps the first 20 items and the newest, 40th in the feed.
const fx = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8");
const NOW = Date.UTC(2026, 11, 30, 12, 0); // 7:00 AM in Cambridge

const FILES: Record<string, string> = {
  "deepmind.google": "deepmind.xml", "openai.com": "openai.xml", "bair.berkeley.edu": "bair.xml", "huggingface.co": "hf-daily-papers.json",
  "blog.kunchenguid.com": "kun.xml", "vladfeinberg.com": "vlad.xml", "sander.ai": "sander.xml", "karpathy.bearblog.dev": "karpathy-bearblog.xml",
  "karpathy.github.io": "karpathy-github.xml", "query1.finance.yahoo.com": "yahoo-chart.json", "search.cnbc.com": "cnbc.xml",
  "www.federalreserve.gov": "fed.xml", "www.thecrimson.com": "crimson.xml",
};
function stub(overrides: Record<string, () => Response> = {}) {
  return vi.fn(async (url: string) => {
    const u = new URL(url);
    if (overrides[u.hostname]) return overrides[u.hostname]();
    if (url === WEATHER_URL) return new Response(JSON.stringify({ properties: { forecast: "https://api.weather.gov/gridpoints/BOX/70,101/forecast" } }));
    if (u.hostname === "api.weather.gov") return new Response(fx("nws-forecast.json"));
    if (u.hostname === "news.google.com") return new Response(fx(u.searchParams.get("q")!.includes("apnews") ? "ap-gn.xml" : "yahoo-gn.xml"));
    return new Response(fx(FILES[u.hostname]));
  });
}
const source = (name: string) => SOURCES.find((s) => s.name === name)!;

describe("parseFeed", () => {
  it("reads RSS titles, links and dates, skipping the channel's own title and link", () => {
    const items = parseFeed(fx("deepmind.xml"));
    expect(items).toHaveLength(3);
    expect(items[0]).toEqual({ title: "Dedicated cryptanalysis safeguards for Gemini", url: expect.stringMatching(/^https:\/\/deepmind\.google\//), at: Date.UTC(2026, 11, 27, 14, 50, 31) });
  });
  it("reads Atom entries, taking the alternate link's href and the published date", () => {
    expect(parseFeed(fx("sander.xml"))[0]).toEqual({
      title: "Continuous diffusion language models", url: "https://sander.ai/2026/08/24/continuous-dlms.html", at: Date.UTC(2026, 7, 23, 23, 0),
    });
  });
  it("unwraps CDATA links and dates, and decodes entities in titles", () => {
    expect(parseFeed(fx("fed.xml"))[0]).toMatchObject({ url: "https://www.federalreserve.gov/newsevents/pressreleases/bcreg20261229a.htm", at: Date.UTC(2026, 11, 29, 19) });
    expect(parseFeed(fx("cnbc.xml")).map((i) => i.title)).toContain("I'm buying Ferrari stock for a competitive edge few companies can match");
  });
  it("leaves the date out of a feed that has none", () => {
    expect(parseFeed(fx("crimson.xml"))[0]).toEqual({ title: "Harvard Temporarily Disables Data Repository, Dozen Research Websites, Citing Cybersecurity Concerns", url: "http://www.thecrimson.com/article/2026/12/29/harvard-research-shutdown-cybersecurity/" });
  });
  // Intent: parse only the items a build can use, since OpenAI's feed lists over 400 and parsing them all costs CPU.
  it("stops after the first MAX_ITEMS items of a newest-first feed", () => {
    const items = parseFeed(fx("openai.xml"));
    expect(items).toHaveLength(MAX_ITEMS);
    expect(items.at(-1)!.title).toBe("How Deutsche Telekom turns conversation into connection");
  });
  it("skips an item cut off before its closing tag", () => {
    const xml = fx("deepmind.xml");
    const cut = xml.slice(0, xml.lastIndexOf("<item>") + 40);
    expect(parseFeed(cut)).toHaveLength(2);
  });
});

describe("fetchSource", () => {
  it("keeps only items inside the source's look-back: DeepMind's 3 days leave the Dec 27 post, drop Dec 22", async () => {
    const items = await fetchSource(source("deepmind"), NOW, stub());
    expect(items.map((i) => i.title)).toEqual(["Dedicated cryptanalysis safeguards for Gemini"]);
  });
  it("looks back 7 days for personal blogs", async () => {
    expect(await fetchSource(source("sander dieleman"), Date.UTC(2026, 7, 25), stub())).toHaveLength(1);
    expect(await fetchSource(source("sander dieleman"), Date.UTC(2026, 11, 30), stub())).toHaveLength(0);
  });
  // Intent: only newest-first feeds stop at MAX_ITEMS, so the news sections keep their newest headlines.
  it("reads all of a Google News feed, which lists by relevance, to find its newest item", async () => {
    const items = await fetchSource(source("yahoo finance"), Date.UTC(2026, 11, 31, 16), stub());
    expect(items[0].title).toBe("Anthropic stock is off to the best start of any giant US IPO since 1999");
  });
  it("drops the Google News publisher suffix from AP titles", async () => {
    const items = await fetchSource(source("ap"), NOW, stub());
    expect(items[0].title).toBe("2 Taiwanese military jets catch fire after colliding on the ground at Tucson International Airport");
  });
  it("ranks Hugging Face papers by upvotes and links them on alphaxiv", async () => {
    const items = await fetchSource(source("hugging face papers"), NOW, stub());
    const ups = JSON.parse(fx("hf-daily-papers.json")).map((x: any) => x.paper).sort((a: any, b: any) => b.upvotes - a.upvotes);
    expect(items[0]).toEqual({ title: ups[0].title, url: `https://www.alphaxiv.org/abs/${ups[0].id}` });
    expect(ups[0].upvotes).toBeGreaterThanOrEqual(ups[1].upvotes);
  });
  it("words the S&P 500 line from the last two closes", async () => {
    expect((await fetchSource(source("s&p 500"), NOW, stub()))[0].title).toBe("s&p 500: 7,393.40, down 0.34% (-25.57)");
  });
  it("reads the first NWS period as a short forecast", async () => {
    expect(await fetchWeather(stub())).toBe("30°F, mostly cloudy");
  });
  it("reads at most 256 KB of a feed", async () => {
    const big = "x".repeat(MAX_BYTES) + `<item><title>too late</title><link>https://e.com/late</link></item>`;
    const items = await fetchSource(source("the crimson"), NOW, stub({ "www.thecrimson.com": () => new Response(fx("crimson.xml") + big) }));
    expect(items.map((i) => i.url)).not.toContain("https://e.com/late");
    expect(items.length).toBeGreaterThan(0);
  });
});

describe("pick", () => {
  const it_ = (n: string) => ({ title: `t ${n}`, url: `https://e.com/${n}` });
  it("takes each source's newest unseen item per round, in list order, up to the limit", () => {
    const got = pick([[it_("a1"), it_("a2"), it_("a3")], [it_("b1"), it_("b2")], [it_("c1")]], new Set(), 5);
    expect(got.map((i) => i.url.slice(-2))).toEqual(["a1", "b1", "c1", "a2", "b2"]);
  });
  it("skips an item seen by url or by title, and a repeat inside one build", () => {
    const seen = new Set(["https://e.com/a1", "t b1"]);
    const got = pick([[it_("a1"), it_("a2")], [it_("b1"), { title: "T A2", url: "https://e.com/other" }, it_("b2")]], seen, 3);
    expect(got.map((i) => i.url.slice(-2))).toEqual(["a2", "b2"]);
  });
});

// Vite drops the node: prefix from imports, and sqlite exists only as node:sqlite, so it loads through require.
const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");
type DatabaseSync = InstanceType<typeof DatabaseSync>;

/** D1 stand-in: in-memory SQLite with the project's migrations applied. */
function d1() {
  const db = new DatabaseSync(":memory:");
  const dir = new URL("../migrations/", import.meta.url);
  for (const f of readdirSync(dir).sort()) db.exec(readFileSync(new URL(f, dir), "utf8"));
  const statement = (sql: string, args: unknown[] = []) => ({
    bind: (...a: unknown[]) => statement(sql, a),
    first: async () => db.prepare(sql).get(...args) ?? null,
    all: async () => ({ results: db.prepare(sql).all(...args) }),
    run: async () => db.prepare(sql).run(...args),
  });
  return { db, env: { DB: { prepare: (sql: string) => statement(sql) } as unknown as D1Database } };
}

// Intent (digest over the free plan's CPU limit): no cron invocation reads more than one source, and the digest is ready before the 7:15 AM push.
describe("runDigest", () => {
  const [first, last] = DIGEST_CRON.split(" ")[0].split("-").map(Number);
  const tick = (m: number) => Date.UTC(2026, 11, 30, 11, m); // 6:m AM in Cambridge
  const hosts = (f: ReturnType<typeof stub>, from: number) => f.mock.calls.slice(from).map(([u]) => new URL(u).hostname).filter((h) => h !== "api.weather.gov");
  const today = (db: DatabaseSync) => db.prepare("SELECT weather, highlights FROM digests WHERE day = '2026-12-30'").get() as { weather: string; highlights: string } | undefined;
  const parts = (db: DatabaseSync) => (db.prepare("SELECT COUNT(*) AS n FROM digest_parts").get() as { n: number }).n;

  it("reads one source a tick from 6:45 and writes the row by the window's last tick", async () => {
    const { db, env } = d1(), f = stub(), read: string[][] = [];
    for (let m = first; m <= last && !today(db); m++) {
      const from = f.mock.calls.length;
      await runDigest(env, tick(m), f);
      read.push(hosts(f, from));
    }
    expect(read.every((h) => h.length === 1)).toBe(true);
    expect(read.flat()).toEqual(SOURCES.map((s) => new URL(s.url).hostname));
    const row = today(db)!;
    expect(row.weather).toBe("30°F, mostly cloudy");
    const bySection = Map.groupBy(JSON.parse(row.highlights) as { section: string; title: string }[], (h) => h.section);
    expect([...bySection.keys()]).toEqual(["ml research", "finance", "news", "harvard crimson"]);
    for (const links of bySection.values()) expect(links.length).toBeLessThanOrEqual(PER_SECTION);
    expect(bySection.get("finance")![0].title).toMatch(/^s&p 500: /);
    expect(parts(db)).toBe(0);
    const from = f.mock.calls.length;
    expect(await runDigest(env, tick(last) + 3_600_000, f)).toBe(false);
    expect(f.mock.calls.length).toBe(from);
  });
  it("skips a failing source and still builds from the rest", async () => {
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    const { db, env } = d1(), f = stub({ "www.thecrimson.com": () => new Response("no", { status: 503 }) });
    for (let m = first; m <= last; m++) await runDigest(env, tick(m), f);
    const highlights = JSON.parse(today(db)!.highlights) as { section: string }[];
    expect(highlights.some((h) => h.section === "harvard crimson")).toBe(false);
    expect(highlights.length).toBeGreaterThan(0);
    expect(err).toHaveBeenCalledWith("digest: the crimson failed", "Error: HTTP 503");
    err.mockRestore();
  });
  it("finishes the row on the next tick when the last source's tick stopped before writing it", async () => {
    const { db, env } = d1(), f = stub();
    for (let m = first; m < first + SOURCES.length - 1; m++) await runDigest(env, tick(m), f);
    const s = SOURCES.at(-1)!;
    db.prepare("INSERT INTO digest_parts (day, source, items) VALUES ('2026-12-30', ?, '[]')").run(s.name);
    const from = f.mock.calls.length;
    expect(await runDigest(env, tick(first + SOURCES.length - 1), f)).toBe(true);
    expect(hosts(f, from)).toEqual([]);
  });
  // Intent: a build where only the weather answered is not stored as the day's digest, so a later hourly run retries.
  it("stores nothing when every source fails, even with the weather, and builds at the next hour", async () => {
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    const { db, env } = d1(), ok = stub();
    const down = async (url: string) => (new URL(url).hostname === "api.weather.gov" ? ok(url) : new Response("no", { status: 429 }));
    for (let m = first; m <= last; m++) expect(await runDigest(env, tick(m), down)).toBe(false);
    expect(today(db)).toBeUndefined();
    expect(parts(db)).toBe(0);
    for (let m = first; m <= last && !today(db); m++) await runDigest(env, tick(m) + 3_600_000, ok);
    expect(JSON.parse(today(db)!.highlights).length).toBeGreaterThan(0);
    err.mockRestore();
  });
});

// Intent: build once, at the first tick from 6:45 AM America/New_York with no row for today.
describe("digestDue", () => {
  it("waits for 6:45 AM Eastern", () => {
    expect(BUILD_AT).toBe(405);
    expect(digestDue(Date.UTC(2026, 11, 30, 11, 30), false)).toBe(false); // 6:30
    expect(digestDue(Date.UTC(2026, 11, 30, 11, 45), false)).toBe(true); // 6:45
  });
  it("stays quiet once today has a row, even late in the day", () => {
    expect(digestDue(Date.UTC(2026, 11, 30, 20, 0), true)).toBe(false);
    expect(digestDue(Date.UTC(2026, 11, 30, 20, 0), false)).toBe(true);
  });
});
