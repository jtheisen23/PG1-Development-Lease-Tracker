// Date helpers. All tracker dates are calendar dates stored as "YYYY-MM-DD" with no time zone;
// "today" is taken in the tracker time zone (America/New_York by default).

export const DEFAULT_TIMEZONE = "America/New_York";

const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** Today's calendar date in the given IANA time zone, as YYYY-MM-DD. */
export function todayIn(timeZone: string = DEFAULT_TIMEZONE, now: Date = new Date()): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(now);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  return `${get("year")}-${get("month")}-${get("day")}`;
}

export function isIsoDate(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const m = ISO_DATE.exec(value);
  if (!m) return false;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const dt = new Date(Date.UTC(y, mo - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === mo - 1 && dt.getUTCDate() === d;
}

function toUtcMs(iso: string): number {
  const [y, m, d] = iso.split("-").map(Number);
  return Date.UTC(y, m - 1, d);
}

/** Whole days from `from` to `to` (positive when `to` is later). */
export function daysBetween(from: string, to: string): number {
  return Math.round((toUtcMs(to) - toUtcMs(from)) / 86_400_000);
}

/**
 * Whole months from `from` to `to`, like Sheets' DATEDIF(from, to, "M"), but signed:
 * negative when `to` is earlier than `from`.
 */
export function monthsBetween(from: string, to: string): number {
  if (to < from) return -monthsBetween(to, from);
  const [fy, fm, fd] = from.split("-").map(Number);
  const [ty, tm, td] = to.split("-").map(Number);
  let months = (ty - fy) * 12 + (tm - fm);
  if (td < fd) months -= 1;
  return months;
}

export function addDays(iso: string, days: number): string {
  const dt = new Date(toUtcMs(iso) + days * 86_400_000);
  return dt.toISOString().slice(0, 10);
}

/** Add calendar months, clamping to the last day of the month (Jan 31 + 1 month = Feb 28/29). */
export function addMonths(iso: string, months: number): string {
  const [y, m, d] = iso.split("-").map(Number);
  const target = new Date(Date.UTC(y, m - 1 + months, 1));
  const lastDay = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
  target.setUTCDate(Math.min(d, lastDay));
  return target.toISOString().slice(0, 10);
}

/**
 * Normalize common date spellings to YYYY-MM-DD. Returns null for anything that is not a
 * complete calendar date (we never guess a missing day or month).
 */
export function normalizeDate(value: unknown): string | null {
  if (value == null) return null;
  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    return value.toISOString().slice(0, 10);
  }
  const s = String(value).trim();
  if (!s) return null;
  const iso = /^(\d{4})-(\d{1,2})-(\d{1,2})(?:[T ].*)?$/.exec(s);
  if (iso) return pad(iso[1], iso[2], iso[3]);
  const us = /^(\d{1,2})\/(\d{1,2})\/(\d{2}|\d{4})$/.exec(s);
  if (us) {
    const year = us[3].length === 2 ? `20${us[3]}` : us[3];
    return pad(year, us[1], us[2]);
  }
  const named = Date.parse(s.replace(/(\d)(st|nd|rd|th)\b/gi, "$1").replace(/\bday of\b/i, ""));
  // Named months need an explicit day too: "May 2029" is incomplete and must stay blank.
  const hasDay = /(?:^|[^\d])\d{1,2}(?:st|nd|rd|th)?(?:[^\d]|$)/i.test(s.replace(/\d{4}/g, " "));
  if (!Number.isNaN(named) && /[a-z]/i.test(s) && /\d{4}/.test(s) && hasDay) {
    const dt = new Date(named);
    return pad(String(dt.getFullYear()), String(dt.getMonth() + 1), String(dt.getDate()));
  }
  return null;
}

function pad(y: string, m: string, d: string): string | null {
  const out = `${y.padStart(4, "0")}-${m.padStart(2, "0")}-${d.padStart(2, "0")}`;
  return isIsoDate(out) ? out : null;
}

/** Format YYYY-MM-DD as M/D/YYYY for display. */
export function formatDate(iso: string | null | undefined): string {
  if (!iso || !isIsoDate(iso)) return iso ?? "";
  const [y, m, d] = iso.split("-").map(Number);
  return `${m}/${d}/${y}`;
}
