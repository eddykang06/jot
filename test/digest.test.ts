import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { BUILD_AT, MAX_BYTES, PER_SECTION, SOURCES, buildDigest, digestDue, fetchSource, fetchWeather, parseFeed, pick, WEATHER_URL } from "../src/digest";

// Fixtures are real responses saved on 2026-12-30 (feed heads trimmed to three items, bodies dropped).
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

describe("buildDigest", () => {
  it("builds the weather line and at most three links a section, from real feeds", async () => {
    const d = (await buildDigest(NOW, new Set(), stub()))!;
    expect(d.weather).toBe("30°F, mostly cloudy");
    const bySection = Map.groupBy(d.highlights, (h) => h.section);
    expect([...bySection.keys()]).toEqual(["ml research", "finance", "news", "harvard crimson"]);
    for (const links of bySection.values()) expect(links.length).toBeLessThanOrEqual(PER_SECTION);
    expect(bySection.get("finance")!.map((h) => h.title)[0]).toMatch(/^s&p 500: /);
  });
  it("skips a failing source and still builds from the rest", async () => {
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    const d = await buildDigest(NOW, new Set(), stub({ "www.thecrimson.com": () => new Response("no", { status: 503 }) }));
    expect(d!.highlights.some((h) => h.section === "harvard crimson")).toBe(false);
    expect(d!.highlights.length).toBeGreaterThan(0);
    expect(err).toHaveBeenCalledWith("digest: the crimson failed", "Error: HTTP 503");
    err.mockRestore();
  });
  it("returns null when every source fails, so the next tick retries", async () => {
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await buildDigest(NOW, new Set(), async () => new Response("no", { status: 429 }))).toBeNull();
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
