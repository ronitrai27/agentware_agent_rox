// One time-window vocabulary for every tool, so the model never has to remember which tool takes
// which words. It never throws: a value it cannot read falls back to the default and says so in a
// note, so a near-miss costs nothing and is never silently treated as something else.
import { humanTime, startOfLocalDay } from "../time";

export type TimeWindow = {
  /** Start of the window; undefined for all time. */
  since: Date | undefined;
  /** What the window is, in words the model can repeat ("today, since 12:00 AM IST"). */
  label: string;
  /** Set when the value asked for could not be read and the default was used instead. */
  note?: string;
};

export const WINDOW_WORDS =
  "today (the user's own calendar day), 24h, 7d, 30d, 90d, all, or a date like 2026-11-29 (from the user's midnight)";

const UNIT_MS = { h: 3_600_000, d: 86_400_000, w: 7 * 86_400_000 } as const;
const ALIASES: Record<string, string> = {
  day: "24h",
  "1d": "24h",
  week: "7d",
  thisweek: "7d",
  month: "30d",
  thismonth: "30d",
  alltime: "all",
  ever: "all",
};

function read(value: string, tz: string, now: number): TimeWindow | null {
  const v = ALIASES[value] ?? value;
  if (v === "all") return { since: undefined, label: "all time" };
  if (v === "today") {
    const since = startOfLocalDay(tz);
    return { since, label: `today, since ${humanTime(since, tz)}` };
  }
  const rel = /^(\d{1,3})(h|hours?|d|days?|w|weeks?)$/.exec(v);
  if (rel) {
    const n = Number(rel[1]);
    const unit = rel[2][0] as keyof typeof UNIT_MS;
    if (n <= 0) return null;
    const since = new Date(now - n * UNIT_MS[unit]);
    const short = unit === "d" && n === 1 ? "24h" : `${n}${unit}`;
    const notToday =
      since < startOfLocalDay(tz) && n * UNIT_MS[unit] <= 2 * UNIT_MS.d;
    return {
      since,
      label: `last ${short}, since ${humanTime(since, tz)}${notToday ? " (reaches into yesterday: not the same as today)" : ""}`,
    };
  }
  if (/^\d{4}-\d{2}-\d{2}$/.test(v)) {
    const since = startOfLocalDay(tz, v);
    return Number.isNaN(since.getTime())
      ? null
      : { since, label: `since ${humanTime(since, tz)}` };
  }
  const at = Date.parse(value);
  if (/^\d{4}-\d{2}-\d{2}T/.test(value) && !Number.isNaN(at))
    return {
      since: new Date(at),
      label: `since ${humanTime(new Date(at), tz)}`,
    };
  return null;
}

/** Reads a window like "today", "24h", "7d" or "2026-11-29". Anything else: the fallback, with a note. */
export function resolveWindow(
  raw: unknown,
  tz: string,
  fallback: string,
): TimeWindow {
  const now = Date.now();
  const value =
    typeof raw === "string"
      ? raw
          .trim()
          .toLowerCase()
          .replace(/[\s_-]+/g, "")
      : "";
  // Dates keep their dashes; only words are squashed.
  const asked =
    typeof raw === "string" && /^\d{4}-\d{2}-\d{2}/.test(raw.trim())
      ? raw.trim()
      : value;
  const found = asked ? read(asked, tz, now) : null;
  if (found) return found;
  const used = read(fallback, tz, now) as TimeWindow;
  return asked
    ? {
        ...used,
        note: `The window "${String(raw).slice(0, 40)}" was not understood, so ${fallback} was used. Windows: ${WINDOW_WORDS}.`,
      }
    : used;
}
