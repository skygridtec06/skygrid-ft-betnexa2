import { describe, expect, it } from "vitest";
import { isApiManagedGameId, sortGamesByKickoffTime } from "@/lib/gameSorting";

describe("upcoming game ordering", () => {
  it("orders by kickoff before admin-added priority", () => {
    const adminGame = {
      id: "admin-23",
      time: "2026-12-10T20:00:00.000Z",
      isAdminAdded: true,
    };
    const earlierGame = {
      id: "api-21",
      time: "2026-12-10T16:00:00.000Z",
      isAdminAdded: false,
    };

    expect(sortGamesByKickoffTime([adminGame, earlierGame]).map((game) => game.id))
      .toEqual(["api-21", "admin-23"]);
  });

  it("keeps admin-added priority when kickoff times are equal without mutating input", () => {
    const adminGame = {
      id: "admin",
      time: "2026-12-10T18:00:00.000Z",
      isAdminAdded: true,
    };
    const apiGame = {
      id: "api",
      time: "2026-12-10T18:00:00.000Z",
      isAdminAdded: false,
    };
    const games = [apiGame, adminGame];

    expect(sortGamesByKickoffTime(games).map((game) => game.id)).toEqual(["admin", "api"]);
    expect(games.map((game) => game.id)).toEqual(["api", "admin"]);
  });

  it("does not treat an admin-added sport-prefixed game as API-managed", () => {
    expect(isApiManagedGameId("bb-123", true)).toBe(false);
    expect(isApiManagedGameId("af-123", false)).toBe(true);
  });
});
