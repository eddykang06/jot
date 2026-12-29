import { localClock } from "./remind";

/** Routine items in display order. Edit here; ids are stored with each check-off. */
export const ROUTINE = [
  { id: "water", label: "Sip of cold water" },
  { id: "skincare", label: "Skincare" },
  { id: "highlights", label: "Read today's highlights" },
  { id: "walk", label: "Morning walk" },
] as const;
export const SKINCARE_STEPS = "Cleanse, moisturize, sunscreen";
export const EMAIL_URL = "https://mail.google.com/mail/u/0/#inbox";
/** Days, and so streaks, always follow Cambridge, MA. */
export const TZ = "America/New_York";

export interface Highlight { section: string; title: string; url: string; why?: string }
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
  const sub: Record<string, { sub: string; link?: string }> = {
    skincare: { sub: SKINCARE_STEPS },
    highlights: digest
      ? { sub: count(digest.highlights.length), link: EMAIL_URL }
      : { sub: "Not arrived yet", link: EMAIL_URL },
    walk: { sub: digest?.weather ? `Cambridge, MA: ${digest.weather}` : "Forecast comes with the digest" },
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
  return `Good morning. ${parts.join(", ")}.`;
}

/** Validates the digest PUT body; returns the digest and its day, or an error message. */
export function parseDigest(b: unknown): { day: string; digest: Digest } | string {
  const x = b as { day?: unknown; weather?: unknown; highlights?: unknown };
  if (typeof x?.day !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(x.day)) return "day must be YYYY-MM-DD";
  if (!Array.isArray(x.highlights) || x.highlights.length > 30) return "highlights must be a list of at most 30";
  const highlights: Highlight[] = [];
  for (const h of x.highlights as Record<string, unknown>[]) {
    if (typeof h?.section !== "string" || typeof h.title !== "string" || typeof h.url !== "string") return "each highlight needs section, title and url";
    if (!/^https?:\/\//.test(h.url)) return "highlight url must be http(s)";
    const why = typeof h.why === "string" && h.why ? h.why.slice(0, 300) : undefined;
    highlights.push({ section: h.section.slice(0, 60), title: h.title.slice(0, 300), url: h.url.slice(0, 2000), ...(why && { why }) });
  }
  return { day: x.day, digest: { weather: typeof x.weather === "string" ? x.weather.slice(0, 200) : "", highlights } };
}
