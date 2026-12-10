import { describe, expect, it } from "vitest";
import {
  buildUtcIsoFromEatDateTime,
  estimateMatchEventClockAnchor,
  formatMatchEventCountdown,
  getMatchEventClockNow,
  normalizeMatchEventTimestamp,
} from "@/lib/matchEventTime";

describe("match event time helpers", () => {
  it("converts Africa/Nairobi time to UTC, including seconds", () => {
    expect(buildUtcIsoFromEatDateTime("2026-06-15", "18:07:09")).toBe("2026-06-15T15:07:09.000Z");
  });

  it("rejects invalid date and time values", () => {
    expect(() => buildUtcIsoFromEatDateTime("2026-02-30", "18:00")).toThrow();
    expect(() => buildUtcIsoFromEatDateTime("2026-06-15", "25:00")).toThrow();
  });

  it("formats a live countdown as hours, minutes, and seconds", () => {
    expect(formatMatchEventCountdown(90_061_000)).toBe("25:01:01");
    expect(formatMatchEventCountdown(-1)).toBe("00:00:00");
  });

  it("treats timezone-less database timestamps as UTC", () => {
    expect(normalizeMatchEventTimestamp("2026-06-15T15:07:09")).toBe("2026-06-15T15:07:09Z");
    expect(normalizeMatchEventTimestamp("2026-06-15T15:07:09+03:00")).toBe("2026-06-15T15:07:09+03:00");
  });

  it("uses a server clock anchor instead of device wall-clock time", () => {
    const anchor = estimateMatchEventClockAnchor(
      "2026-06-15T15:07:09.000Z",
      1000,
      1200,
    );
    if (!anchor) throw new Error("Expected a valid server time anchor");

    expect(anchor).toEqual({ serverTimeMs: Date.parse("2026-06-15T15:07:09.000Z") + 100, monotonicTimeMs: 1200 });
    expect(getMatchEventClockNow(anchor, 2200)).toBe(Date.parse("2026-06-15T15:07:09.000Z") + 1100);
    expect(estimateMatchEventClockAnchor("invalid", 1000, 1200)).toBeNull();
  });
});
