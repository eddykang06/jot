export const DAY = 86_400_000;

export interface Rung { status: "open" | "done" | "someday"; rung: number; due_at: number | null }

/** Later ladder: +7 days, +30 days, then Someday with no reminders. */
export function later(now: number, rung: number): Rung {
  if (rung <= 0) return { status: "open", rung: 1, due_at: now + 7 * DAY };
  if (rung === 1) return { status: "open", rung: 2, due_at: now + 30 * DAY };
  return { status: "someday", rung: 3, due_at: null };
}

/** An open dump is on northstar's plan, not in the page's later list, when new or when its ladder date has arrived. */
export function isBackTonight(d: Rung, now: number): boolean {
  return d.status === "open" && (d.rung === 0 || (d.due_at !== null && d.due_at <= now));
}
