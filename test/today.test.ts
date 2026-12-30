import { describe, expect, it } from "vitest";
import { buildToday, morningBody, parseDigest, streak, todayDate, week } from "../src/today";
import { dueDate } from "../src/remind";

const days = (...d: string[]) => new Set(d);

// Intent (Today page): "a day counts only when every item is checked"; days use America/New_York dates.
describe("streak and week", () => {
  it("counts consecutive complete days ending today", () => {
    expect(streak(days("2026-12-27", "2026-12-28", "2026-12-29"), "2026-12-29")).toBe(3);
  });
  it("keeps yesterday's streak while today is still in progress", () => {
    expect(streak(days("2026-12-27", "2026-12-28"), "2026-12-29")).toBe(2);
  });
  it("breaks on a missed day and crosses a year boundary", () => {
    expect(streak(days("2026-12-26", "2026-12-28", "2026-12-29"), "2026-12-29")).toBe(2);
    expect(streak(days("2026-12-31", "2027-01-01"), "2027-01-01")).toBe(2);
    expect(streak(days(), "2026-12-29")).toBe(0);
  });
  it("shows the last 7 days, today last", () => {
    const w = week(days("2026-12-29", "2026-12-24"), "2026-12-29");
    expect(w.map((d) => d.day)).toEqual(["2026-12-23", "2026-12-24", "2026-12-25", "2026-12-26", "2026-12-27", "2026-12-28", "2026-12-29"]);
    expect(w.filter((d) => d.done).map((d) => d.day)).toEqual(["2026-12-24", "2026-12-29"]);
  });
  it("dates by Eastern time: 2 AM UTC on Dec 30 is still Dec 29 in Cambridge", () => {
    expect(todayDate(Date.UTC(2026, 11, 30, 2, 0))).toBe("2026-12-29");
    expect(todayDate(Date.UTC(2026, 11, 30, 5, 30))).toBe("2026-12-30");
  });
});

// Intent: routine order and sublines (skincare steps, highlight count with email link, Cambridge forecast).
describe("today view", () => {
  const digest = { weather: "34°F, clear", highlights: [{ section: "News", title: "A headline", url: "https://example.com/a", why: "Matters" }] };
  it("lists the four items in order with sublines from the digest", () => {
    const t = buildToday("2026-12-29", new Set(["water"]), days(), digest);
    expect(t.items.map((i) => [i.label, i.done])).toEqual([
      ["Sip of cold water", true], ["Skincare", false], ["Read today's highlights", false], ["Morning walk", false],
    ]);
    expect(t.items[1].sub).toBe("Cleanse, moisturize, sunscreen");
    expect(t.items[2].sub).toBe("1 highlight");
    expect(t.items[3].sub).toBe("Cambridge, MA: 34°F, clear");
  });
  it("says so when the digest has not arrived", () => {
    const t = buildToday("2026-12-29", new Set(), days(), null);
    expect(t.digest).toBeNull();
    expect(t.items[2].sub).toBe("Not arrived yet");
  });
});

// Intent: push body like 'Good morning. 4 to do, 4 highlights.' at 7:15 in the device's time zone.
describe("morning push", () => {
  it("words the body", () => {
    expect(morningBody(4, 4)).toBe("Good morning. 4 to do, 4 highlights.");
    expect(morningBody(3, 1)).toBe("Good morning. 3 to do, 1 highlight.");
    expect(morningBody(2, null)).toBe("Good morning. 2 to do.");
  });
  it("is due at 7:15 local, once a day, not before", () => {
    // 2026-12-29 12:20 UTC is 7:20 AM in Boston.
    const t = Date.UTC(2026, 11, 29, 12, 20);
    expect(dueDate("America/New_York", "07:15", null, t)).toBe("2026-12-29");
    expect(dueDate("America/New_York", "07:15", "2026-12-29", t)).toBeNull();
    expect(dueDate("America/New_York", "07:15", null, Date.UTC(2026, 11, 29, 12, 10))).toBeNull();
    expect(dueDate("Europe/Berlin", "07:15", null, t)).toBeNull();
  });
});

// Intent: PUT /api/today/digest takes {day, weather, highlights:[{section,title,url,why?}]}.
describe("digest body", () => {
  const ok = { day: "2026-12-29", weather: "34°F", highlights: [{ section: "News", title: "T", url: "https://e.com", why: "because" }, { section: "Finance", title: "U", url: "http://e.com/u" }] };
  it("accepts the documented shape and keeps why only when sent", () => {
    const p = parseDigest(ok);
    expect(p).toEqual({ day: "2026-12-29", digest: { weather: "34°F", highlights: ok.highlights } });
  });
  it("rejects bad days, missing fields and non-http urls", () => {
    expect(parseDigest({ ...ok, day: "today" })).toMatch(/day/);
    expect(parseDigest({ ...ok, highlights: [{ section: "News", title: "T" }] })).toMatch(/section, title and url/);
    expect(parseDigest({ ...ok, highlights: [{ section: "News", title: "T", url: "javascript:alert(1)" }] })).toMatch(/http/);
    expect(parseDigest(null)).toMatch(/day/);
  });
});
