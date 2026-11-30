// The user's clock. The browser sends its IANA time zone with each message, so "today" is the
// user's day and times read like "yesterday, 10:19 AM IST" instead of raw UTC.
// Pure Intl, no dependencies; every function falls back to UTC rather than throwing.

const DAY_MS = 86_400_000;

/** An IANA zone this runtime knows, or null. */
export function validTimeZone(tz: unknown): string | null {
  if (typeof tz !== "string" || !tz || tz.length > 64) return null;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return tz;
  } catch {
    return null;
  }
}

/** The zone this server runs in, else UTC. Used when no browser said which zone. */
export const serverTimeZone = () =>
  validTimeZone(Intl.DateTimeFormat().resolvedOptions().timeZone) ?? "UTC";

const partsCache = new Map<string, Intl.DateTimeFormat>();
function partsFormat(tz: string) {
  let f = partsCache.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", {
      timeZone: tz,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
    partsCache.set(tz, f);
  }
  return f;
}

/** The wall clock in `tz` at `at`, as numbers. */
function wall(at: Date, tz: string) {
  const p: Record<string, number> = {};
  for (const { type, value } of partsFormat(tz).formatToParts(at))
    if (type !== "literal") p[type] = Number(value);
  return {
    y: p.year,
    m: p.month,
    d: p.day,
    ms: Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second),
  };
}

/** How far `tz` is ahead of UTC at `at`, in ms. */
const offsetMs = (at: Date, tz: string) =>
  wall(at, tz).ms - Math.floor(at.getTime() / 1000) * 1000;

/** The user's calendar date at `at`, as YYYY-MM-DD. */
export function localDate(tz: string, at = new Date()): string {
  const { y, m, d } = wall(at, tz);
  return `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

/** Midnight in `tz` of `ymd` (YYYY-MM-DD), or of today there when left out, as a UTC instant. */
export function startOfLocalDay(tz: string, ymd?: string): Date {
  const [y, m, d] = (ymd ?? localDate(tz)).split("-").map(Number);
  const guess = Date.UTC(y, m - 1, d);
  // Once with the offset near midnight, once more in case a DST change sits in between.
  let at = guess - offsetMs(new Date(guess), tz);
  at = guess - offsetMs(new Date(at), tz);
  return new Date(at);
}

const zoneNameCache = new Map<string, string>();
/** A short zone name: IST, PST, CET; GMT+5:30 only when no locale has a name for it. */
function zoneName(tz: string, at: Date) {
  const key = `${tz}|${offsetMs(at, tz)}`;
  const hit = zoneNameCache.get(key);
  if (hit) return hit;
  let name = "UTC";
  for (const locale of ["en-US", "en-IN", "en-GB"]) {
    name =
      new Intl.DateTimeFormat(locale, { timeZone: tz, timeZoneName: "short" })
        .formatToParts(at)
        .find((p) => p.type === "timeZoneName")?.value ?? name;
    if (!/^(GMT|UTC)[+-]/.test(name)) break;
  }
  zoneNameCache.set(key, name);
  return name;
}

const dayIndex = (ymd: string) => {
  const [y, m, d] = ymd.split("-").map(Number);
  return Date.UTC(y, m - 1, d) / DAY_MS;
};

/** "today, 10:19 AM IST", "yesterday, 10:19 AM IST", "27 Nov, 10:19 AM IST" (with the year if not this year). */
export function humanTime(
  at: Date | null,
  tz: string,
  now = new Date(),
): string | null {
  if (!at) return null;
  try {
    const day = localDate(tz, at);
    const today = localDate(tz, now);
    const diff = dayIndex(today) - dayIndex(day);
    const time = new Intl.DateTimeFormat("en-US", {
      timeZone: tz,
      hour: "numeric",
      minute: "2-digit",
    }).format(at);
    const date =
      diff === 0
        ? "today"
        : diff === 1
          ? "yesterday"
          : new Intl.DateTimeFormat("en-GB", {
              timeZone: tz,
              day: "numeric",
              month: "short",
              ...(day.slice(0, 4) !== today.slice(0, 4)
                ? { year: "numeric" as const }
                : {}),
            }).format(at);
    return `${date}, ${time} ${zoneName(tz, at)}`;
  } catch {
    return at.toISOString();
  }
}
