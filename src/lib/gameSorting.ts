export interface KickoffSortable {
  time: string;
  isAdminAdded?: boolean;
}

export function isApiManagedGameId(gameId: string, isAdminAdded = false): boolean {
  return !isAdminAdded && /^(af|ab|bb|tn|ck|bx)-/i.test(String(gameId || ""));
}

export function sortGamesByKickoffTime<T extends KickoffSortable>(games: T[]): T[] {
  return [...games].sort((a, b) => {
    const timeA = new Date(a.time).getTime();
    const timeB = new Date(b.time).getTime();

    if (timeA !== timeB) {
      if (Number.isNaN(timeA)) return 1;
      if (Number.isNaN(timeB)) return -1;
      return timeA - timeB;
    }

    return Number(Boolean(b.isAdminAdded)) - Number(Boolean(a.isAdminAdded));
  });
}
