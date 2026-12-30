import { DAY, isBackTonight, type Rung } from "./ladder";

export interface ReviewDevice { tz: string; review_time: string; last_review_date: string | null }

/** Local calendar date and minutes-since-midnight in an IANA zone. */
export function localClock(now: number, tz: string): { date: string; minutes: number } {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat("en-CA", {
      timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit",
    }).formatToParts(new Date(now)).map((x) => [x.type, x.value]),
  );
  return { date: `${p.year}-${p.month}-${p.day}`, minutes: Number(p.hour) * 60 + Number(p.minute) };
}

const WINDOW_MIN = 180;

/**
 * Returns the local date to record when a push at `time` (HH:MM, device zone) is due: the time has
 * passed today, no more than 3 hours ago (a late cron still sends; a day-old one does not), and
 * it was not sent yet today. Null otherwise.
 */
export function dueDate(tz: string, time: string, last: string | null, now: number): string | null {
  try { localClock(now, tz); } catch { tz = "UTC"; }
  const { date, minutes } = localClock(now, tz);
  const [h, m] = time.split(":").map(Number);
  const at = h * 60 + m;
  if (minutes < at || minutes >= at + WINDOW_MIN) return null;
  return last === date ? null : date;
}

export const reviewDue = (d: ReviewDevice, now: number): string | null =>
  dueDate(d.tz, d.review_time, d.last_review_date, now);

export function reviewBody(tonight: number, due: number): string {
  const parts: string[] = [];
  if (tonight) parts.push(`${tonight} to look at`);
  if (due) parts.push(`${due} back from later`);
  return parts.join(", ");
}

/** Today's open dumps (new in the last 24 hours) and ladder dumps that came due. */
export function reviewCounts(open: (Rung & { created_at: number })[], now: number): { tonight: number; due: number } {
  return {
    tonight: open.filter((d) => d.rung === 0 && d.created_at > now - DAY).length,
    due: open.filter((d) => d.rung > 0 && isBackTonight(d, now)).length,
  };
}
