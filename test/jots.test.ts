import { describe, expect, it } from "vitest";
import { Inbox } from "../src/inbox";
import { dayFor } from "../src/jots";

// Intent (AHD-13 jot-handoff): list() gives each jot its America/New_York day: the capture day when new,
// the due day when laddered, none for someday.
describe("dayFor", () => {
  it("uses the New York capture day for a new jot, even when UTC is already the next day", () => {
    const created_at = Date.UTC(2027, 0, 2, 2, 30); // 9:30 PM on Jan 1 in New York
    expect(dayFor({ status: "open", rung: 0, due_at: null, created_at })).toBe("2027-01-01");
  });
  it("uses the due day for a laddered jot", () => {
    const due_at = Date.UTC(2027, 0, 9, 14);
    expect(dayFor({ status: "open", rung: 1, due_at, created_at: Date.UTC(2027, 0, 2, 14) })).toBe("2027-01-09");
  });
  it("has no day for someday", () => {
    expect(dayFor({ status: "someday", rung: 3, due_at: null, created_at: Date.UTC(2027, 0, 2, 14) })).toBeNull();
  });
});

// Intent (AHD-13 jot-handoff): northstar can reach only these four calls, and a bad argument fails before any write.
describe("Inbox", () => {
  it("rejects a non-integer id before touching the database", () => {
    const inbox = new Inbox({} as never, {} as never);
    expect(() => inbox.done("1; DROP TABLE dumps" as never)).toThrow(TypeError);
    expect(() => inbox.later(1, 1.5)).toThrow(TypeError);
  });
});
