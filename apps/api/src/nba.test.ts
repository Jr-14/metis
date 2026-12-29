import { assert, expect, it } from "@effect/vitest";
import { Effect, Fiber } from "effect";
import { TestClock } from "effect/testing";
import { createApp } from "./app";
import { NbaService } from "./nba/service";

const playerDirectoryFixture = {
  resultSets: [
    {
      name: "OtherResult",
      headers: ["IGNORED"],
      rowSet: [["ignored"]],
    },
    {
      name: "CommonAllPlayers",
      headers: ["TEAM_ABBREVIATION", "DISPLAY_FIRST_LAST", "TEAM_ID", "PERSON_ID"],
      rowSet: [
        ["LAL", "Alex Smith", 1610612747, 101],
        ["BOS", "Alex Smith", 1610612738, 202],
        ["", "Alex Smith", 0, 303],
        ["GSW", "Stephen Curry", 1610612744, 201939],
      ],
    },
  ],
};

const rosterFixture = {
  resultSets: [
    {
      name: "Coaches",
      headers: ["COACH_ID", "COACH_NAME"],
      rowSet: [[1, "Ignored Coach"]],
    },
    {
      name: "CommonTeamRoster",
      headers: ["PLAYER", "PLAYER_ID", "TeamID"],
      rowSet: [
        ["Roster Player", 808, 1610612747],
        ["Another Player", 909, 1610612747],
      ],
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
  options: { readonly maxConcurrency?: number } = {},
) => {
  const app = createApp(":memory:", {
    baseUrl: "https://nba-fixture.example/custom/api",
    fetch: fetchImplementation,
    ...options,
  });
  try {
    await run(app);
  } finally {
    await app.dispose();
  }
};

it("player search maps rows by headers, preserves duplicate names, and marks teamless players", async () => {
  const requestedUrls: URL[] = [];
  await withApp(
    makeFixtureFetch(
      () => new Response(JSON.stringify(playerDirectoryFixture), { status: 200 }),
      requestedUrls,
    ),
    async (app) => {
      const response = await app.request("/api/nba/players?q=Alex%20Smith&season=2026-27");
      assert.strictEqual(response.status, 200);
      assert.deepStrictEqual(await response.json(), {
        season: "2026-27",
        query: "Alex Smith",
        players: [
          {
            personId: 101,
            displayFirstLast: "Alex Smith",
            teamId: 1610612747,
            teamAbbreviation: "LAL",
          },
          {
            personId: 202,
            displayFirstLast: "Alex Smith",
            teamId: 1610612738,
            teamAbbreviation: "BOS",
          },
          {
            personId: 303,
            displayFirstLast: "Alex Smith",
            teamId: null,
            teamAbbreviation: null,
          },
        ],
      });
    },
  );

  assert.strictEqual(requestedUrls.length, 1);
  const requestedUrl = requestedUrls[0];
  assert.strictEqual(requestedUrl?.origin, "https://nba-fixture.example");
  assert.strictEqual(requestedUrl?.pathname, "/custom/api/stats/commonallplayers");
  assert.strictEqual(requestedUrl?.searchParams.get("LeagueID"), "00");
  assert.strictEqual(requestedUrl?.searchParams.get("Season"), "2026-27");
  assert.strictEqual(requestedUrl?.searchParams.get("IsOnlyCurrentSeason"), "1");
});

it("repeated searches reuse the season directory and an empty result remains a successful response", async () => {
  let requestCount = 0;
  await withApp(
    makeFixtureFetch(() => {
      requestCount += 1;
      return new Response(JSON.stringify(playerDirectoryFixture), { status: 200 });
    }),
    async (app) => {
      const noMatches = await app.request("/api/nba/players?q=Nobody&season=2026-27");
      assert.strictEqual(noMatches.status, 200);
      assert.deepStrictEqual(await noMatches.json(), {
        season: "2026-27",
        query: "Nobody",
        players: [],
      });

      const matches = await app.request("/api/nba/players?q=Stephen&season=2026-27");
      assert.strictEqual(matches.status, 200);
      assert.deepStrictEqual(await matches.json(), {
        season: "2026-27",
        query: "Stephen",
        players: [
          {
            personId: 201939,
            displayFirstLast: "Stephen Curry",
            teamId: 1610612744,
            teamAbbreviation: "GSW",
          },
        ],
      });
    },
  );
  assert.strictEqual(requestCount, 1);
});

it("NBA read endpoints validate query parameters through their Effect schemas", async () => {
  let requestCount = 0;
  await withApp(
    makeFixtureFetch(() => {
      requestCount += 1;
      return new Response(JSON.stringify(playerDirectoryFixture), { status: 200 });
    }),
    async (app) => {
      const playerResponse = await app.request("/api/nba/players?q=Alex&season=2026-7");
      assert.strictEqual(playerResponse.status, 400);
      expect(await playerResponse.json()).toMatchObject({
        error: { code: "VALIDATION_ERROR" },
      });

      const rosterResponse = await app.request("/api/nba/teams/1610612747/roster?season=bad");
      assert.strictEqual(rosterResponse.status, 400);
      expect(await rosterResponse.json()).toMatchObject({
        error: { code: "VALIDATION_ERROR" },
      });

      const emptySearchResponse = await app.request("/api/nba/players?q=%20%20&season=2026-27");
      assert.strictEqual(emptySearchResponse.status, 400);

      const invalidTeamResponse = await app.request(
        "/api/nba/teams/not-a-team/roster?season=2026-27",
      );
      assert.strictEqual(invalidTeamResponse.status, 400);
    },
  );

  assert.strictEqual(requestCount, 0);
});

it("team roster lookup decodes CommonTeamRoster only and reuses the requested team result", async () => {
  const requestedUrls: URL[] = [];
  await withApp(
    makeFixtureFetch(
      () => new Response(JSON.stringify(rosterFixture), { status: 200 }),
      requestedUrls,
    ),
    async (app) => {
      const first = await app.request("/api/nba/teams/1610612747/roster?season=2026-27");
      assert.strictEqual(first.status, 200);
      assert.deepStrictEqual(await first.json(), {
        season: "2026-27",
        teamId: 1610612747,
        players: [
          { teamId: 1610612747, playerId: 808, player: "Roster Player" },
          { teamId: 1610612747, playerId: 909, player: "Another Player" },
        ],
      });

      const second = await app.request("/api/nba/teams/1610612747/roster?season=2026-27");
      assert.strictEqual(second.status, 200);
    },
  );

  assert.strictEqual(requestedUrls.length, 1);
  const requestedUrl = requestedUrls[0];
  assert.strictEqual(requestedUrl?.pathname, "/custom/api/stats/commonteamroster");
  assert.strictEqual(requestedUrl?.searchParams.get("TeamID"), "1610612747");
  assert.strictEqual(requestedUrl?.searchParams.get("Season"), "2026-27");
  assert.strictEqual(requestedUrl?.searchParams.get("LeagueID"), "00");
});

it("NBA upstream failures and malformed responses have distinct API errors", async () => {
  await withApp(
    makeFixtureFetch(() => new Response("upstream unavailable", { status: 503 })),
    async (app) => {
      const response = await app.request("/api/nba/players?q=Alex&season=2026-27");
      assert.strictEqual(response.status, 502);
      expect(await response.json()).toMatchObject({
        error: { code: "NBA_UPSTREAM_ERROR" },
      });
    },
  );

  await withApp(
    makeFixtureFetch(
      () =>
        new Response(
          JSON.stringify({ resultSets: [{ name: "WrongResult", headers: [], rowSet: [] }] }),
          {
            status: 200,
          },
        ),
    ),
    async (app) => {
      const response = await app.request("/api/nba/players?q=Alex&season=2026-27");
      assert.strictEqual(response.status, 502);
      expect(await response.json()).toMatchObject({
        error: { code: "NBA_DATA_ERROR" },
      });
    },
  );

  await withApp(
    makeFixtureFetch(
      () =>
        new Response(
          JSON.stringify({
            resultSets: [
              {
                name: "CommonAllPlayers",
                headers: ["PERSON_ID", "DISPLAY_FIRST_LAST"],
                rowSet: [],
              },
            ],
          }),
          { status: 200 },
        ),
    ),
    async (app) => {
      const response = await app.request("/api/nba/players?q=Alex&season=2026-27");
      assert.strictEqual(response.status, 502);
      expect(await response.json()).toMatchObject({
        error: { code: "NBA_DATA_ERROR" },
      });
    },
  );
});

it.effect(
  "player directories and team rosters are reloaded when their cache entries expire",
  () => {
    const requestedUrls: URL[] = [];
    const layer = NbaService.layer({
      fetch: makeFixtureFetch(
        (url) =>
          Response.json(
            url.pathname.endsWith("/commonallplayers") ? playerDirectoryFixture : rosterFixture,
          ),
        requestedUrls,
      ),
    });

    return Effect.gen(function* () {
      const nba = yield* NbaService;
      const lookupBoth = Effect.all([
        nba.searchPlayers("2026-27", "Alex"),
        nba.getTeamRoster(1610612747, "2026-27"),
      ]);

      yield* lookupBoth;
      yield* TestClock.adjust("59 seconds");
      yield* lookupBoth;
      assert.lengthOf(requestedUrls, 2);

      yield* TestClock.adjust("1 second");
      yield* lookupBoth;
      assert.deepStrictEqual(
        requestedUrls.map((url) => url.pathname),
        [
          "/api/stats/commonallplayers",
          "/api/stats/commonteamroster",
          "/api/stats/commonallplayers",
          "/api/stats/commonteamroster",
        ],
      );
    }).pipe(Effect.provide(layer));
  },
);

for (const stalledStage of ["headers", "body"] as const) {
  it.effect(
    `a stalled NBA response (${stalledStage}) aborts and allows the lookup to retry`,
    () => {
      const requestSignals: Array<AbortSignal | null | undefined> = [];
      const layer = NbaService.layer({
        maxConcurrency: 1,
        fetch: async (_, options) => {
          requestSignals.push(options?.signal);
          if (requestSignals.length > 1) return Response.json(rosterFixture);
          if (stalledStage === "headers") return new Promise<Response>(() => {});
          return new Response(new ReadableStream());
        },
      });

      return Effect.gen(function* () {
        const nba = yield* NbaService;
        const lookup = nba.getTeamRoster(1610612747, "2026-27");
        const first = yield* lookup.pipe(Effect.flip, Effect.forkChild({ startImmediately: true }));
        const shared = yield* lookup.pipe(
          Effect.flip,
          Effect.forkChild({ startImmediately: true }),
        );
        assert.lengthOf(requestSignals, 1);

        yield* TestClock.adjust("15 seconds");
        const error = yield* Fiber.join(first);
        expect(error).toMatchObject({
          _tag: "NbaFetchError",
          endpoint: "/stats/commonteamroster",
          message: "The NBA data source request timed out.",
        });
        expect(yield* Fiber.join(shared)).toMatchObject({ _tag: "NbaFetchError" });
        assert.isTrue(requestSignals[0]?.aborted);

        const roster = yield* lookup;
        assert.strictEqual(roster[0]?.player, "Roster Player");
        assert.lengthOf(requestSignals, 2);
      }).pipe(Effect.provide(layer));
    },
  );
}

it("the team roster cache evicts old results", async () => {
  let requestCount = 0;
  await withApp(
    makeFixtureFetch(() => {
      requestCount += 1;
      return new Response(JSON.stringify(rosterFixture), { status: 200 });
    }),
    async (app) => {
      for (let teamId = 1; teamId <= 129; teamId += 1) {
        const response = await app.request(`/api/nba/teams/${teamId}/roster?season=2026-27`);
        assert.strictEqual(response.status, 200);
      }

      const evictedTeam = await app.request("/api/nba/teams/1/roster?season=2026-27");
      assert.strictEqual(evictedTeam.status, 200);
    },
  );

  assert.strictEqual(requestCount, 130);
});

it("concurrent NBA requests are limited by the shared HTTP client", async () => {
  let activeRequests = 0;
  let maximumActiveRequests = 0;
  let startedRequests = 0;
  const responseResolvers: Array<(response: Response) => void> = [];
  const startWaiters: Array<{ readonly target: number; readonly resolve: () => void }> = [];

  const waitForStartedRequests = (target: number) => {
    if (startedRequests >= target) return Promise.resolve();
    return new Promise<void>((resolve) => {
      startWaiters.push({ target, resolve });
    });
  };

  const releaseRequests = (count: number) => {
    const resolvers = responseResolvers.splice(0, count);
    assert.strictEqual(resolvers.length, count);
    for (const resolve of resolvers) {
      activeRequests -= 1;
      resolve(new Response(JSON.stringify(rosterFixture), { status: 200 }));
    }
  };

  const fetchImplementation = makeFixtureFetch(
    () =>
      new Promise<Response>((resolve) => {
        activeRequests += 1;
        maximumActiveRequests = Math.max(maximumActiveRequests, activeRequests);
        startedRequests += 1;
        responseResolvers.push(resolve);
        for (let index = startWaiters.length - 1; index >= 0; index -= 1) {
          const waiter = startWaiters[index];
          if (waiter && startedRequests >= waiter.target) {
            startWaiters.splice(index, 1);
            waiter.resolve();
          }
        }
      }),
  );

  await withApp(
    fetchImplementation,
    async (app) => {
      const responsesPromise = Promise.all(
        [1, 2, 3, 4, 5].map((teamId) =>
          app.request(`/api/nba/teams/${teamId}/roster?season=2026-27`),
        ),
      );
      await waitForStartedRequests(2);
      assert.strictEqual(maximumActiveRequests, 2);
      releaseRequests(2);

      await waitForStartedRequests(4);
      releaseRequests(2);

      await waitForStartedRequests(5);
      releaseRequests(1);

      const responses = await responsesPromise;
      assert.isTrue(responses.every((response) => response.status === 200));
    },
    { maxConcurrency: 2 },
  );

  assert.strictEqual(maximumActiveRequests, 2);
});

it("schedule and roster requests share the configured NBA concurrency limit", async () => {
  const scheduleFixture = {
    leagueSchedule: {
      leagueId: "00",
      seasonYear: "2025-26",
      gameDates: [
        {
          gameDate: "10/03/2025 00:00:00",
          games: [
            {
              gameId: "0022600010",
              gameDateTimeUTC: "2025-10-03T23:30:00Z",
              gameStatus: 1,
              gameStatusText: "Scheduled",
              homeTeam: { teamId: 1610612738 },
              awayTeam: { teamId: 1610612753 },
            },
          ],
        },
      ],
    },
  };
  const pendingRequests: Array<{
    readonly url: URL;
    readonly resolve: (response: Response) => void;
  }> = [];
  const startWaiters: Array<{ readonly target: number; readonly resolve: () => void }> = [];
  let startedRequests = 0;

  const waitForStartedRequests = (target: number) => {
    if (startedRequests >= target) return Promise.resolve();
    return new Promise<void>((resolve) => {
      startWaiters.push({ target, resolve });
    });
  };

  const fetchImplementation: typeof fetch = async (input) => {
    const url = new URL(String(input));
    startedRequests += 1;
    return new Promise<Response>((resolve) => {
      pendingRequests.push({ url, resolve });
      for (let index = startWaiters.length - 1; index >= 0; index -= 1) {
        const waiter = startWaiters[index];
        if (waiter && startedRequests >= waiter.target) {
          startWaiters.splice(index, 1);
          waiter.resolve();
        }
      }
    });
  };

  const releaseNextRequest = () => {
    const request = pendingRequests.shift();
    if (!request) throw new Error("Expected a pending NBA request.");
    const responseBody = request.url.pathname.endsWith("/scheduleleaguev2")
      ? scheduleFixture
      : rosterFixture;
    request.resolve(Response.json(responseBody));
  };

  const app = createApp(":memory:", {
    baseUrl: "https://nba-fixture.example/api",
    fetch: fetchImplementation,
    maxConcurrency: 1,
    now: () => new Date("2025-10-03T20:00:00Z"),
  });

  try {
    const scheduleResponse = app.request(
      "/api/schedule?season=2025-26&startDate=2025-10-03&endDate=2025-10-03",
    );
    const rosterResponse = app.request("/api/nba/teams/1610612747/roster?season=2025-26");

    await waitForStartedRequests(1);
    assert.strictEqual(startedRequests, 1);
    assert.lengthOf(pendingRequests, 1);
    releaseNextRequest();

    await waitForStartedRequests(2);
    assert.strictEqual(startedRequests, 2);
    assert.lengthOf(pendingRequests, 1);
    releaseNextRequest();

    const responses = await Promise.all([scheduleResponse, rosterResponse]);
    assert.isTrue(responses.every((response) => response.status === 200));
  } finally {
    await app.dispose();
  }
});
