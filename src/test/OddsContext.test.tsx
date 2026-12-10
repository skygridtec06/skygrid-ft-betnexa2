import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OddsProvider, useOdds } from "@/context/OddsContext";

type TestGame = {
  id: string;
  game_id: string;
  league: string;
  home_team: string;
  away_team: string;
  home_odds: number;
  draw_odds: number;
  away_odds: number;
  time: string;
  status: "upcoming" | "live";
  is_admin_added: boolean;
  markets: Record<string, number>;
};

const gameRow: TestGame = {
  id: "game-uuid",
  game_id: "g-automated-match",
  league: "Test League",
  home_team: "Home",
  away_team: "Away",
  home_odds: 2,
  draw_odds: 3,
  away_odds: 4,
  time: "2099-12-10T18:00:00.000Z",
  status: "upcoming",
  is_admin_added: true,
  markets: { home: 2, draw: 3, away: 4 },
};

const jsonResponse = (games: TestGame[], extra: Record<string, unknown> = {}) => ({
  ok: true,
  json: async () => ({ success: true, games, has_more: false, ...extra }),
}) as Response;

describe("OddsProvider status refresh", () => {
  let currentStatus: "upcoming" | "live";
  let filteredReadsMissTransition: boolean;
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    localStorage.clear();
    currentStatus = "upcoming";
    filteredReadsMissTransition = false;
    fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input), window.location.origin);
      if (url.pathname.endsWith("/times/batch")) {
        return jsonResponse([]);
      }

      const status = url.searchParams.get("status");
      if (filteredReadsMissTransition && status) {
        return jsonResponse([]);
      }
      if (url.searchParams.get("priority") === "true") {
        return jsonResponse(currentStatus === "upcoming" ? [gameRow] : []);
      }
      return jsonResponse([{ ...gameRow, status: currentStatus }]);
    });
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("keeps a game visible when its status changes during refresh", async () => {
    function Probe() {
      const { games, refreshGames } = useOdds();
      const match = games.find((game) => game.id === gameRow.game_id);

      return (
        <>
          <button
            type="button"
            onClick={() => {
              currentStatus = "live";
              filteredReadsMissTransition = true;
              void refreshGames();
            }}
          >
            Kick off
          </button>
          <output data-testid="match-status">{match?.status || "missing"}</output>
        </>
      );
    }

    render(
      <OddsProvider>
        <Probe />
      </OddsProvider>
    );

    await waitFor(() => {
      expect(screen.getByTestId("match-status")).toHaveTextContent("upcoming");
    });

    const callsBeforeRefresh = fetchMock.mock.calls.length;
    fireEvent.click(screen.getByRole("button", { name: "Kick off" }));

    await waitFor(() => {
      expect(screen.getByTestId("match-status")).toHaveTextContent("live");
    });

    const refreshCalls = fetchMock.mock.calls
      .slice(callsBeforeRefresh)
      .map(([input]) => new URL(String(input), window.location.origin));
    expect(refreshCalls.length).toBeGreaterThan(0);
    expect(refreshCalls.every((url) => !url.searchParams.has("status"))).toBe(true);
  });
});
