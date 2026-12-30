import { localClock } from "./remind";

/** Routine items in display order. Edit here; ids are stored with each check-off. */
export const ROUTINE = [
  { id: "water", label: "sip of cold water" },
  { id: "skincare", label: "skincare" },
  { id: "highlights", label: "read today's highlights" },
  { id: "walk", label: "morning walk" },
] as const;
export const SKINCARE_STEPS = "cleanse, moisturize, sunscreen";
/** Days, and so streaks, always follow Cambridge, MA. */
export const TZ = "America/New_York";

export interface Highlight { section: string; title: string; url: string }
export interface Digest { weather: string; highlights: Highlight[] }

const count = (n: number): string => `${n} ${n === 1 ? "highlight" : "highlights"}`;

export const todayDate = (now: number): string => localClock(now, TZ).date;

export function addDays(day: string, n: number): string {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/** Consecutive complete days ending today, or yesterday while today is still in progress. */
export function streak(complete: Set<string>, today: string): number {
  let day = complete.has(today) ? today : addDays(today, -1);
  let n = 0;
  for (; complete.has(day); day = addDays(day, -1)) n++;
  return n;
}

export function week(complete: Set<string>, today: string): { day: string; done: boolean }[] {
  return Array.from({ length: 7 }, (_, i) => {
    const day = addDays(today, i - 6);
    return { day, done: complete.has(day) };
  });
}

export function buildToday(day: string, checked: Set<string>, complete: Set<string>, digest: Digest | null) {
  const sub: Record<string, { sub: string }> = {
    skincare: { sub: SKINCARE_STEPS },
    highlights: { sub: digest ? count(digest.highlights.length) : "not built yet" },
    walk: { sub: digest?.weather ? `cambridge, ma: ${digest.weather}` : "forecast comes with the digest" },
  };
  return {
    day,
    items: ROUTINE.map((r) => ({ id: r.id, label: r.label, done: checked.has(r.id), ...sub[r.id] })),
    digest,
    streak: streak(complete, day),
    week: week(complete, day),
  };
}

export function morningBody(todo: number, highlights: number | null): string {
  const parts = [`${todo} to do`];
  if (highlights !== null) parts.push(count(highlights));
  return `good morning. ${parts.join(", ")}.`;
}
