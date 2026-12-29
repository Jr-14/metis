import { assert, expect, it } from "@effect/vitest";
import { createApp } from "../app";

const playerGameLogFixture = {
  resultSets: [
    {
      name: "OtherResult",
      headers: ["GAME_ID"],
      rowSet: [["ignored"]],
    },
    {
      name: "PlayerGameLog",
      headers: [
        "tov",
        "Player_ID",
        "GAME_ID",
        "GAME_DATE",
        "MIN",
        "FGM",
        "FGA",
        "FTM",
        "FTA",
        "FG3M",
        "PTS",
        "REB",
        "AST",
        "STL",
        "BLK",
      ],
      rowSet: [
        [3, 2544, "0022600001", "Nov 09, 2026", 33, 3, 6, 2, 4, 1, 9, 5, 6, 1, 0],
        [1, 2544, "0022600002", "NOV 10, 2026", 0, 0, 0, 0, 0, 0, 0, 2, 0, 0, 1],
        [5, 2544, "0022600003", "NOV 11, 2026", "38:00", 10, 15, 8, 9, 4, 32, 8, 9, 2, 1],
        [0, 2544, "0022600004", "NOV 12, 2026", "40:00", 11, 18, 6, 7, 5, 33, 9, 10, 3, 2],
      ],
    },
  ],
};

const emptyPlayerGameLogFixture = {
  resultSets: [
    {
      name: "PlayerGameLog",
      headers: [
        "Player_ID",
        "Game_ID",
        "GAME_DATE",
        "MIN",
        "FGM",
        "FGA",
        "FTM",
        "FTA",
        "FG3M",
        "PTS",
        "REB",
        "AST",
        "STL",
        "BLK",
        "TOV",
      ],
      rowSet: [],
    },
  ],
};

const makeFixtureFetch =
  (respond: (url: URL) => Response | Promise<Response>, requestedUrls: URL[] = []): typeof fetch =>
  async (input) => {
    const url = new URL(
      input instanceof URL ? input.href : typeof input === "string" ? input : input.url,
    );
    requestedUrls.push(url);
    return respond(url);
  };

const withApp = async (
  fetchImplementation: typeof fetch,
  run: (app: ReturnType<typeof createApp>) => Promise<void>,
) => {
  const app = createApp(":memory:", {
    baseUrl: "https://nba-fixture.example/api",
    fetch: fetchImplementation,
  });
  try {
    await run(app);
  } finally {
    await app.dispose();
  }
};

it("decodes whole player game rows by headers and calculates inclusive as-of averages", async () => {
  const requestedUrls: URL[] = [];
  await withApp(
    makeFixtureFetch(() => Response.json(playerGameLogFixture), requestedUrls),
    async (app) => {
      const response = await app.request(
        "/api/nba/players/2544/stats?season=2026-27&asOfDate=2026-11-10",
      );
      const body = await response.json();
      assert.strictEqual(response.status, 200, JSON.stringify(body));
      assert.deepStrictEqual(body, {
        kind: "available",
        playerId: 2544,
        season: "2026-27",
        asOfDate: "2026-11-10",
        gamesPlayed: 2,
        games: [
          {
            playerId: 2544,
            gameId: "0022600001",
            gameDate: "2026-11-09",
            minutes: 33,
            fgm: 3,
            fga: 6,
            ftm: 2,
            fta: 4,
            threePointersMade: 1,
            points: 9,
            rebounds: 5,
            assists: 6,
            steals: 1,
            blocks: 0,
            turnovers: 3,
          },
          {
            playerId: 2544,
            gameId: "0022600002",
            gameDate: "2026-11-10",
            minutes: 0,
            fgm: 0,
            fga: 0,
            ftm: 0,
            fta: 0,
            threePointersMade: 0,
            points: 0,
            rebounds: 2,
            assists: 0,
            steals: 0,
            blocks: 1,
            turnovers: 1,
          },
        ],
        perGameAverages: {
          fgm: 1.5,
          fga: 3,
          ftm: 1,
          fta: 2,
          threePointersMade: 0.5,
          points: 4.5,
          rebounds: 3.5,
          assists: 3,
          steals: 0.5,
          blocks: 0.5,
          turnovers: 2,
        },
      });

      const earlierCutoff = await app.request(
        "/api/nba/players/2544/stats?season=2026-27&asOfDate=2026-11-09",
      );
      const earlierStats = await earlierCutoff.json();
      expect(earlierStats).toMatchObject({
        kind: "available",
        gamesPlayed: 1,
        games: [{ gameId: "0022600001" }],
        perGameAverages: { fgm: 3, fga: 6, threePointersMade: 1, turnovers: 3 },
      });
    },
  );

  assert.lengthOf(requestedUrls, 1);
  assert.strictEqual(requestedUrls[0]?.pathname, "/api/stats/playergamelog");
  assert.strictEqual(requestedUrls[0]?.searchParams.get("PlayerID"), "2544");
  assert.strictEqual(requestedUrls[0]?.searchParams.get("LeagueID"), "00");
  assert.strictEqual(requestedUrls[0]?.searchParams.get("Season"), "2026-27");
  assert.strictEqual(requestedUrls[0]?.searchParams.get("SeasonType"), "Regular Season");
  assert.isFalse(requestedUrls[0]?.searchParams.has("DateTo"));
});

it("returns an explicit no-games result for a player with no eligible history", async () => {
  await withApp(
    makeFixtureFetch(() => Response.json(emptyPlayerGameLogFixture)),
    async (app) => {
      const response = await app.request(
        "/api/nba/players/2544/stats?season=2026-27&asOfDate=2026-11-10",
      );
      assert.strictEqual(response.status, 200);
      assert.deepStrictEqual(await response.json(), {
        kind: "no-games",
        playerId: 2544,
        season: "2026-27",
        asOfDate: "2026-11-10",
        gamesPlayed: 0,
        games: [],
        perGameAverages: null,
      });
    },
  );
});

it("validates player history route inputs before calling the NBA proxy", async () => {
  let requestCount = 0;
  await withApp(
    makeFixtureFetch(() => {
      requestCount += 1;
      return Response.json(playerGameLogFixture);
    }),
    async (app) => {
      const invalidDate = await app.request(
        "/api/nba/players/2544/stats?season=2026-27&asOfDate=2026-02-30",
      );
      assert.strictEqual(invalidDate.status, 400);
      expect(await invalidDate.json()).toMatchObject({
        error: { code: "VALIDATION_ERROR" },
      });

      const invalidPlayer = await app.request(
        "/api/nba/players/not-a-player/stats?season=2026-27&asOfDate=2026-11-10",
      );
      assert.strictEqual(invalidPlayer.status, 400);

      const missingDate = await app.request("/api/nba/players/2544/stats?season=2026-27");
      assert.strictEqual(missingDate.status, 400);
    },
  );
  assert.strictEqual(requestCount, 0);
});

it("keeps player game-log retrieval and malformed-data failures distinct from no games", async () => {
  await withApp(
    makeFixtureFetch(() => new Response("upstream unavailable", { status: 503 })),
    async (app) => {
      const response = await app.request(
        "/api/nba/players/2544/stats?season=2026-27&asOfDate=2026-11-10",
      );
      assert.strictEqual(response.status, 502);
      expect(await response.json()).toMatchObject({
        error: { code: "NBA_UPSTREAM_ERROR" },
      });
    },
  );

  await withApp(
    makeFixtureFetch(() =>
      Response.json({
        resultSets: [{ name: "OtherResult", headers: [], rowSet: [] }],
      }),
    ),
    async (app) => {
      const response = await app.request(
        "/api/nba/players/2544/stats?season=2026-27&asOfDate=2026-11-10",
      );
      assert.strictEqual(response.status, 502);
      expect(await response.json()).toMatchObject({
        error: { code: "NBA_DATA_ERROR" },
      });
    },
  );
});
