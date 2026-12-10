const EAT_UTC_OFFSET_HOURS = 3;

export interface MatchEventClockAnchor {
  serverTimeMs: number;
  monotonicTimeMs: number;
}

export function normalizeMatchEventTimestamp(timestamp: string): string {
  return /(?:Z|[+-]\d{2}:?\d{2})$/i.test(timestamp) ? timestamp : `${timestamp}Z`;
}

export function estimateMatchEventClockAnchor(
  serverTimestamp: string,
  requestStartedAt: number,
  responseReceivedAt: number,
): MatchEventClockAnchor | null {
  const serverTimeMs = Date.parse(serverTimestamp);
  if (!Number.isFinite(serverTimeMs)) return null;

  return {
    serverTimeMs: serverTimeMs + Math.max(0, responseReceivedAt - requestStartedAt) / 2,
    monotonicTimeMs: responseReceivedAt,
  };
}

export function getMatchEventClockNow(anchor: MatchEventClockAnchor, monotonicNow: number): number {
  return anchor.serverTimeMs + monotonicNow - anchor.monotonicTimeMs;
}

export function buildUtcIsoFromEatDateTime(eatDate: string, eatTime: string): string {
  const dateMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(eatDate);
  const timeMatch = /^(\d{2}):(\d{2})(?::(\d{2}))?$/.exec(eatTime);
  if (!dateMatch || !timeMatch) {
    throw new Error("Please enter a valid Africa/Nairobi date and time.");
  }

  const [, yearText, monthText, dayText] = dateMatch;
  const [, hourText, minuteText, secondText] = timeMatch;
  const year = Number(yearText);
  const month = Number(monthText);
  const day = Number(dayText);
  const hour = Number(hourText);
  const minute = Number(minuteText);
  const second = Number(secondText || 0);

  const dateCheck = new Date(Date.UTC(year, month - 1, day));
  if (
    dateCheck.getUTCFullYear() !== year ||
    dateCheck.getUTCMonth() !== month - 1 ||
    dateCheck.getUTCDate() !== day ||
    hour > 23 ||
    minute > 59 ||
    second > 59
  ) {
    throw new Error("Please enter a valid Africa/Nairobi date and time.");
  }

  return new Date(Date.UTC(year, month - 1, day, hour - EAT_UTC_OFFSET_HOURS, minute, second)).toISOString();
}

export function formatMatchEventCountdown(millisecondsRemaining: number): string {
  const totalSeconds = Math.max(0, Math.floor(millisecondsRemaining / 1000));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;

  return [hours, minutes, seconds].map((value) => String(value).padStart(2, "0")).join(":");
}
