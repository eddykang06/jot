import { describe, expect, it } from "vitest";
import { DAY, later, isBackTonight } from "../src/ladder";

// Intent: "Later ladder: +7 days, +30 days, then Someday with no pushes" (QUD-3 plan, question 2).
describe("later ladder", () => {
  const now = Date.UTC(2026, 11, 29, 12);
  it("moves +7 days, then +30 days, then Someday", () => {
    const a = later(now, 0);
    expect(a).toEqual({ status: "open", rung: 1, due_at: now + 7 * DAY });
    const b = later(now, a.rung);
    expect(b).toEqual({ status: "open", rung: 2, due_at: now + 30 * DAY });
    expect(later(now, b.rung)).toEqual({ status: "someday", rung: 3, due_at: null });
  });
  it("keeps Someday as Someday", () => {
    expect(later(now, 3).status).toBe("someday");
  });
  it("shows new dumps and due ladder dumps in Back tonight, not parked, done or someday ones", () => {
    expect(isBackTonight({ status: "open", rung: 0, due_at: null }, now)).toBe(true);
    expect(isBackTonight({ status: "open", rung: 1, due_at: now - 1 }, now)).toBe(true);
    expect(isBackTonight({ status: "open", rung: 1, due_at: now + DAY }, now)).toBe(false);
    expect(isBackTonight({ status: "done", rung: 0, due_at: null }, now)).toBe(false);
    expect(isBackTonight({ status: "someday", rung: 3, due_at: null }, now)).toBe(false);
  });
});
