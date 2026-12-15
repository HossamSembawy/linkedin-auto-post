export const CAIRO_TZ = "Africa/Cairo";

export interface CairoLocal {
  year: number;
  month: number; // 1-12
  day: number;
  hour: number;
  minute: number;
}

export interface CairoLocalWithWeekday extends CairoLocal {
  weekday: number; // 0 = Sunday ... 6 = Saturday
}

const formatter = new Intl.DateTimeFormat("en-US", {
  timeZone: CAIRO_TZ,
  hourCycle: "h23",
  year: "numeric",
  month: "numeric",
  day: "numeric",
  hour: "numeric",
  minute: "numeric",
});

/** Cairo wall-clock fields for an instant, DST-aware. */
export function toCairoLocal(instant: Date): CairoLocalWithWeekday {
  const parts = Object.fromEntries(
    formatter.formatToParts(instant).map((p) => [p.type, Number(p.value)]),
  );
  const local: CairoLocal = {
    year: parts.year!,
    month: parts.month!,
    day: parts.day!,
    hour: parts.hour!,
    minute: parts.minute!,
  };
  const weekday = new Date(Date.UTC(local.year, local.month - 1, local.day)).getUTCDay();
  return { ...local, weekday };
}

const asUtcMs = (l: CairoLocal) =>
  Date.UTC(l.year, l.month - 1, l.day, l.hour, l.minute);

/**
 * The instant at which Cairo's wall clock reads `local`. Converges on the
 * offset in force at that moment, so it is correct either side of a DST
 * change. A time skipped by the spring change resolves to just after it.
 */
export function cairoLocalToInstant(local: CairoLocal): Date {
  const target = asUtcMs(local);
  let guess = target;
  for (let i = 0; i < 3; i++) {
    const offset = asUtcMs(toCairoLocal(new Date(guess))) - guess;
    guess = target - offset;
  }
  return new Date(guess);
}

export interface CalendarDay {
  year: number;
  month: number; // 1-12
  day: number;
}

/** Calendar arithmetic on a plain date, with no time zone involved. */
export function addDays(day: CalendarDay, days: number): CalendarDay {
  const d = new Date(Date.UTC(day.year, day.month - 1, day.day + days));
  return { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate() };
}

const slotFormatter = new Intl.DateTimeFormat("en-GB", {
  timeZone: CAIRO_TZ,
  weekday: "long",
  day: "numeric",
  month: "short",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

/** e.g. "Sunday 18 Jan, 09:00", in Cairo time. */
export function formatCairoSlot(instant: Date): string {
  const p = Object.fromEntries(slotFormatter.formatToParts(instant).map((x) => [x.type, x.value]));
  return `${p.weekday} ${p.day} ${p.month}, ${p.hour}:${p.minute}`;
}
