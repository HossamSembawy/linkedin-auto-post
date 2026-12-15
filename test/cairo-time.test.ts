import { describe, expect, it } from "vitest";
import { cairoLocalToInstant, toCairoLocal } from "../src/cairo-time";

// Egypt: UTC+2 in winter, UTC+3 in summer. DST 2026 starts Fri 24 Apr
// (at 00:00) and ends Thu 29 Oct (at 24:00).
const nineAm = (year: number, month: number, day: number) =>
  cairoLocalToInstant({ year, month, day, hour: 9, minute: 0 }).toISOString();

describe("cairoLocalToInstant", () => {
  it("maps 09:00 Cairo to 07:00Z in winter", () => {
    expect(nineAm(2026, 1, 15)).toBe("2026-01-15T07:00:00.000Z");
  });

  it("maps 09:00 Cairo to 06:00Z in summer", () => {
    expect(nineAm(2026, 7, 15)).toBe("2026-07-15T06:00:00.000Z");
  });

  it("keeps 09:00 Cairo on both sides of the spring DST start", () => {
    expect(nineAm(2026, 4, 23)).toBe("2026-04-23T07:00:00.000Z");
    expect(nineAm(2026, 4, 24)).toBe("2026-04-24T06:00:00.000Z");
  });

  it("keeps 09:00 Cairo on both sides of the autumn DST end", () => {
    expect(nineAm(2026, 10, 29)).toBe("2026-10-29T06:00:00.000Z");
    expect(nineAm(2026, 10, 30)).toBe("2026-10-30T07:00:00.000Z");
  });
});

describe("toCairoLocal", () => {
  it("reads Cairo wall-clock time and weekday from an instant", () => {
    // Fri 2026-07-17 15:00Z is 18:00 in Cairo (summer), the weekly drafting time.
    expect(toCairoLocal(new Date("2026-07-17T15:00:00Z"))).toEqual({
      year: 2026,
      month: 7,
      day: 17,
      hour: 18,
      minute: 0,
      weekday: 5,
    });
  });

  it("rolls over to the next Cairo day after 22:00Z in winter", () => {
    // Sun 2026-01-18 22:30Z is Mon 00:30 in Cairo.
    expect(toCairoLocal(new Date("2026-01-18T22:30:00Z"))).toMatchObject({
      day: 19,
      hour: 0,
      minute: 30,
      weekday: 1,
    });
  });
});
