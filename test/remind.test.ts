import { describe, expect, it } from "vitest";
import { reviewDue, reviewBody, reviewCounts } from "../src/remind";

// Intent: "one push at the review time (9 PM default, in the device's own time zone)".
describe("evening review timing", () => {
  const dev = (tz: string, last: string | null = null) => ({ tz, review_time: "21:00", last_review_date: last });
  // 2026-12-30 02:05 UTC is 9:05 PM on Dec 29 in Boston (UTC-5) and 3:05 AM Dec 30 in Berlin.
  const t = Date.UTC(2026, 11, 30, 2, 5);
  it("is due at 9 PM in the device's own zone and not in another", () => {
    expect(reviewDue(dev("America/New_York"), t)).toBe("2026-12-29");
    expect(reviewDue(dev("Europe/Berlin"), t)).toBeNull();
  });
  it("is not due before the review time or after the 3 hour window", () => {
    expect(reviewDue(dev("America/New_York"), Date.UTC(2026, 11, 30, 1, 45))).toBeNull();
    expect(reviewDue(dev("America/New_York"), Date.UTC(2026, 11, 30, 5, 5))).toBeNull();
  });
  it("sends once per local day", () => {
    expect(reviewDue(dev("America/New_York", "2026-12-29"), t)).toBeNull();
    expect(reviewDue(dev("America/New_York", "2026-12-28"), t)).toBe("2026-12-29");
  });
  it("follows daylight saving: 9 PM in Berlin in summer is 19:00 UTC", () => {
    expect(reviewDue(dev("Europe/Berlin"), Date.UTC(2026, 6, 1, 19, 0))).toBe("2026-07-01");
    expect(reviewDue(dev("Europe/Berlin"), Date.UTC(2026, 11, 1, 19, 0))).toBeNull();
  });
  it("falls back to UTC for an unknown zone", () => {
    expect(reviewDue(dev("Mars/Base"), Date.UTC(2026, 11, 29, 21, 5))).toBe("2026-12-29");
  });
  it("words the body from today's and due counts", () => {
    expect(reviewBody(3, 1)).toBe("3 to look at, 1 back from Later");
    expect(reviewBody(0, 2)).toBe("2 back from Later");
  });

  // Intent: the push lists "today's open dumps and any due from the ladder", not every old untouched dump.
  it("counts new dumps from the last 24 hours and due ladder dumps only", () => {
    const now = Date.UTC(2026, 11, 30, 2, 5);
    const H = 3_600_000;
    const open = [
      { status: "open" as const, rung: 0, due_at: null, created_at: now - 2 * H },
      { status: "open" as const, rung: 0, due_at: null, created_at: now - 30 * H },
      { status: "open" as const, rung: 1, due_at: now - H, created_at: now - 9 * 24 * H },
      { status: "open" as const, rung: 2, due_at: now + 5 * 24 * H, created_at: now - 9 * 24 * H },
    ];
    expect(reviewCounts(open, now)).toEqual({ tonight: 1, due: 1 });
  });
});
