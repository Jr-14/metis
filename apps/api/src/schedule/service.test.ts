import { assert, it } from "@effect/vitest";
import { Effect, Fiber } from "effect";
import { TestClock } from "effect/testing";
import { createApp } from "../app";
import { ScheduleUnavailableError, ValidationError } from "../errors";
import { ScheduleService } from "./service";

const schedulePayload = {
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
            gameStatusText: "7:30 pm ET",
            homeTeam: { teamId: 1610612738 },
            awayTeam: { teamId: 1610612753 },
          },
          {
            gameId: "0022600011",
            gameDateTimeUTC: "2025-10-04T00:00:00Z",
            gameStatus: 1,
            gameStatusText: "8:00 pm ET",
            homeTeam: { teamId: 1610612744 },
            awayTeam: { teamId: 1610612745 },
          },
        ],
      },
      { gameDate: "10/05/2025 00:00:00", games: [] },
    ],
  },
};

it.effect(
  "NBA schedule adapter requests one full league schedule with the required parameters",
  () => {
    const requestDetails: { url?: URL } = {};
    let requests = 0;
    const service = ScheduleService.layer({
      baseUrl: "https://nba.test/api",
      fetch: async (input, init) => {
        requests += 1;
        requestDetails.url = new URL(String(input));
        assert.strictEqual(init?.method, "GET");
        return Response.json(schedulePayload);
      },
      now: () => new Date("2025-10-03T20:00:00Z"),
    });

    return Effect.gen(function* () {
      yield* ScheduleService.use((schedule) =>
        schedule.read({
          season: "2025-26",
          startDate: "2025-10-03",
          endDate: "2025-10-03",
        }),
      );
      assert.strictEqual(requests, 1);
      assert.strictEqual(requestDetails.url?.pathname, "/api/stats/scheduleleaguev2");
      assert.strictEqual(requestDetails.url?.searchParams.get("LeagueID"), "00");
      assert.strictEqual(requestDetails.url?.searchParams.get("Season"), "2025-26");
    }).pipe(Effect.provide(service));
  },
);

it("schedule API returns one normalized schedule with reusable slate and team lookups", async () => {
  let requests = 0;
  const app = createApp(":memory:", {
    fetchSchedule: () => {
      requests += 1;
      return Effect.succeed(schedulePayload);
    },
    now: () => new Date("2025-10-03T23:30:00Z"),
  });

  try {
    const response = await app.request(
      "/api/schedule?season=2025-26&startDate=2025-10-03&endDate=2025-10-04",
    );
    assert.strictEqual(response.status, 200);
    const result = (await response.json()) as {
      season: string;
      slates: Array<{
        gameDate: string;
        games: Array<{ gameId: string }>;
        cutoff: { kind: string; locked?: boolean };
      }>;
      teamGamesById: Record<string, Array<{ gameId: string }>>;
    };
    assert.strictEqual(requests, 1);
    assert.strictEqual(result.season, "2025-26");
    assert.strictEqual(result.slates[0]?.gameDate, "2025-10-03");
    assert.strictEqual(result.slates[0]?.games[0]?.gameId, "0022600010");
    assert.strictEqual(result.slates[0]?.cutoff.kind, "scheduled");
    assert.strictEqual(result.slates[0]?.cutoff.locked, true);
    assert.strictEqual(result.slates[1]?.cutoff.kind, "no-scheduled-games");
    assert.strictEqual(result.teamGamesById["1610612744"]?.[0]?.gameId, "0022600011");
  } finally {
    await app.dispose();
  }
});

it("schedule API rejects invalid ranges before making an NBA request", async () => {
  let requests = 0;
  const app = createApp(":memory:", {
    fetchSchedule: () => {
      requests += 1;
      return Effect.succeed(schedulePayload);
    },
    now: () => new Date("2026-01-10T20:00:00Z"),
  });

  try {
    const response = await app.request(
      "/api/schedule?season=2025-26&startDate=2026-01-11&endDate=2026-01-10",
    );
    assert.strictEqual(response.status, 400);
    assert.deepStrictEqual(await response.json(), {
      error: {
        code: "VALIDATION_ERROR",
        message: "Provide a valid NBA season and an inclusive date range of at most 366 days.",
      },
    });
    assert.strictEqual(requests, 0);
  } finally {
    await app.dispose();
  }
});

it("schedule API reports upstream failures without returning private details", async () => {
  const app = createApp(":memory:", {
    fetchSchedule: () =>
      Effect.fail(
        new ScheduleUnavailableError({
          message: "The NBA schedule is currently unavailable.",
        }),
      ),
    now: () => new Date("2026-01-10T20:00:00Z"),
  });

  try {
    const response = await app.request(
      "/api/schedule?season=2025-26&startDate=2026-01-10&endDate=2026-01-10",
    );
    assert.strictEqual(response.status, 503);
    assert.deepStrictEqual(await response.json(), {
      error: {
        code: "SCHEDULE_UNAVAILABLE",
        message: "The NBA schedule is currently unavailable.",
      },
    });
  } finally {
    await app.dispose();
  }
});

it.effect("schedule service rejects malformed schedule coverage as unavailable", () => {
  const service = ScheduleService.layer({
    fetchSchedule: () =>
      Effect.succeed({ leagueSchedule: { gameDates: [{ gameDate: "2026-01-10" }] } }),
    now: () => new Date("2026-01-10T20:00:00Z"),
  });

  return Effect.gen(function* () {
    const error = yield* Effect.flip(
      ScheduleService.use((schedule) =>
        schedule.read({
          season: "2025-26",
          startDate: "2026-01-10",
          endDate: "2026-01-10",
        }),
      ),
    );
    assert.instanceOf(error, ScheduleUnavailableError);
  }).pipe(Effect.provide(service));
});

it.effect("schedule service treats a mismatched league or season as unavailable", () => {
  const range = {
    season: "2025-26",
    startDate: "2025-10-03",
    endDate: "2025-10-03",
  };
  const mismatchedPayloads = [
    {
      leagueSchedule: {
        ...schedulePayload.leagueSchedule,
        seasonYear: "2024-25",
      },
    },
    {
      leagueSchedule: {
        ...schedulePayload.leagueSchedule,
        leagueId: "10",
      },
    },
  ];

  return Effect.gen(function* () {
    for (const payload of mismatchedPayloads) {
      const read = ScheduleService.use((schedule) => schedule.read(range)).pipe(
        Effect.provide(
          ScheduleService.layer({
            fetchSchedule: () => Effect.succeed(payload),
          }),
        ),
      );
      const error = yield* Effect.flip(read);
      assert.instanceOf(error, ScheduleUnavailableError);
    }
  });
});

it.effect("schedule service returns a typed validation failure for malformed input", () => {
  const service = ScheduleService.layer({ fetchSchedule: () => Effect.succeed(schedulePayload) });
  return Effect.gen(function* () {
    const error = yield* Effect.flip(
      ScheduleService.use((schedule) => schedule.read({ season: "bad" })),
    );
    assert.instanceOf(error, ValidationError);
  }).pipe(Effect.provide(service));
});

it.effect("a stalled schedule request is cancelled and can be retried", () => {
  const requestSignals: Array<AbortSignal | null | undefined> = [];
  const service = ScheduleService.layer({
    maxConcurrency: 1,
    fetch: async (_, options) => {
      requestSignals.push(options?.signal);
      if (requestSignals.length > 1) return Response.json(schedulePayload);
      return new Promise<Response>(() => {});
    },
    now: () => new Date("2025-10-03T20:00:00Z"),
  });

  return Effect.gen(function* () {
    const read = ScheduleService.use((schedule) =>
      schedule.read({
        season: "2025-26",
        startDate: "2025-10-03",
        endDate: "2025-10-03",
      }),
    );
    const first = yield* read.pipe(Effect.flip, Effect.forkChild({ startImmediately: true }));
    assert.strictEqual(requestSignals.length, 1);

    yield* TestClock.adjust("15 seconds");
    const error = yield* Fiber.join(first);
    assert.instanceOf(error, ScheduleUnavailableError);
    assert.isTrue(requestSignals[0]?.aborted);

    const retried = yield* read;
    assert.strictEqual(retried.slates[0]?.gameDate, "2025-10-03");
    assert.strictEqual(requestSignals.length, 2);
  }).pipe(Effect.provide(service));
});
