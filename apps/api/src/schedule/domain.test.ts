import { assert, it } from "@effect/vitest";
import { Schema } from "effect";
import { evaluateSlate, isFantasyScoringGame, readScheduleRange, teamGamesOnDate } from "./domain";
import { normalizeNbaSchedule } from "./nba-adapter";
import { NbaSchedulePayloadSchema, ScheduleRangeSchema } from "./schema";

const game = (overrides: Record<string, unknown> = {}) => ({
  gameId: "0022600001",
  gameDateTimeUTC: "2026-01-10T23:30:00Z",
  gameStatus: 1,
  gameStatusText: "7:30 pm ET",
  homeTeam: { teamId: 1610612738 },
  awayTeam: { teamId: 1610612753 },
  ...overrides,
});

const payload = (gameDates: readonly unknown[]) => ({
  leagueSchedule: {
    leagueId: "00",
    seasonYear: "2025-26",
    gameDates,
  },
});

const normalize = (input: unknown) => {
  const decoded = Schema.decodeUnknownSync(NbaSchedulePayloadSchema)(input);
  const result = normalizeNbaSchedule(decoded, "2025-26");
  if (!result.ok) throw new Error(result.reason);
  return result.schedule;
};

it("normalizes NBA-listed dates without regrouping by the next-day UTC tipoff", () => {
  const schedule = normalize(
    payload([
      {
        gameDate: "10/03/2025 00:00:00",
        games: [
          game({
            gameId: "0022600007",
            gameDateTimeUTC: "2025-10-04T02:00:00Z",
          }),
        ],
      },
      { gameDate: "10/05/2025 00:00:00", games: [] },
    ]),
  );

  const slate = evaluateSlate(schedule, "2025-10-03", new Date("2025-10-04T01:00:00Z"));
  assert.strictEqual(slate.gameDate, "2025-10-03");
  assert.strictEqual(slate.games[0]?.gameDate, "2025-10-03");
  assert.strictEqual(slate.games[0]?.gameId, "0022600007");
  assert.strictEqual(slate.games[0]?.gameDateTimeUTC, "2025-10-04T02:00:00Z");
  assert.strictEqual(slate.cutoff.kind, "scheduled");
});

it("locks a scheduled slate at exact cutoff equality", () => {
  const schedule = normalize(payload([{ gameDate: "2026-01-10", games: [game()] }]));

  const slate = evaluateSlate(schedule, "2026-01-10", new Date("2026-01-10T23:30:00Z"));
  assert.deepStrictEqual(slate.cutoff, {
    kind: "scheduled",
    firstTipoffUTC: "2026-01-10T23:30:00Z",
    locked: true,
  });
});

it("uses the first league-wide tipoff, not only games for fantasy roster teams", () => {
  const schedule = normalize(
    payload([
      {
        gameDate: "2026-01-10",
        games: [
          game({
            gameId: "0022600002",
            gameDateTimeUTC: "2026-01-10T23:00:00Z",
            homeTeam: { teamId: 1610612740 },
            awayTeam: { teamId: 1610612741 },
          }),
          game({
            gameId: "0022600003",
            gameDateTimeUTC: "2026-01-10T23:30:00Z",
          }),
        ],
      },
      { gameDate: "2026-01-12", games: [] },
    ]),
  );

  const slate = evaluateSlate(schedule, "2026-01-10", new Date("2026-01-10T23:10:00Z"));
  assert.deepStrictEqual(slate.cutoff, {
    kind: "scheduled",
    firstTipoffUTC: "2026-01-10T23:00:00Z",
    locked: true,
  });
});

it("a delay does not extend the scheduled tipoff cutoff", () => {
  const schedule = normalize(
    payload([
      {
        gameDate: "2026-01-10",
        games: [
          game({
            gameStatusText: "Delayed",
            gameDateTimeUTC: "2026-01-10T23:30:00Z",
          }),
        ],
      },
      { gameDate: "2026-01-12", games: [] },
    ]),
  );

  const beforeScheduledTip = evaluateSlate(
    schedule,
    "2026-01-10",
    new Date("2026-01-10T23:29:59Z"),
  );
  const atScheduledTip = evaluateSlate(schedule, "2026-01-10", new Date("2026-01-10T23:30:00Z"));
  assert.strictEqual(beforeScheduledTip.cutoff.kind, "scheduled");
  assert.strictEqual(atScheduledTip.cutoff.kind, "scheduled");
  if (
    beforeScheduledTip.cutoff.kind !== "scheduled" ||
    atScheduledTip.cutoff.kind !== "scheduled"
  ) {
    assert.fail("Expected both schedule cutoffs to be established.");
  }
  assert.strictEqual(beforeScheduledTip.cutoff.locked, false);
  assert.strictEqual(atScheduledTip.cutoff.locked, true);
});

it("keeps non-counting games out of fantasy projection while retaining league-wide cutoff", () => {
  const schedule = normalize(
    payload([
      {
        gameDate: "2026-01-10",
        games: [
          game({
            gameId: "0012600001",
            gameDateTimeUTC: "2026-01-10T22:00:00Z",
          }),
        ],
      },
    ]),
  );

  const slate = evaluateSlate(schedule, "2026-01-10", new Date("2026-01-10T21:00:00Z"));
  assert.strictEqual(slate.fantasyGames.length, 0);
  assert.deepStrictEqual(slate.cutoff, {
    kind: "scheduled",
    firstTipoffUTC: "2026-01-10T22:00:00Z",
    locked: false,
  });
  const nonCountingGame = slate.games[0];
  assert.ok(nonCountingGame);
  assert.strictEqual(isFantasyScoringGame(nonCountingGame), false);
});

it("distinguishes verified empty dates from dates outside known coverage", () => {
  const schedule = normalize(
    payload([
      { gameDate: "2026-01-10", games: [] },
      { gameDate: "2026-01-12", games: [game({ gameDateTimeUTC: "2026-01-13T01:00:00Z" })] },
    ]),
  );

  const empty = evaluateSlate(schedule, "2026-01-11", new Date("2026-01-11T00:00:00Z"));
  const unknown = evaluateSlate(schedule, "2026-01-09", new Date("2026-01-09T00:00:00Z"));
  assert.deepStrictEqual(empty, {
    gameDate: "2026-01-11",
    coverage: "verified",
    games: [],
    fantasyGames: [],
    cutoff: { kind: "no-scheduled-games" },
  });
  assert.strictEqual(unknown.coverage, "unknown");
  assert.deepStrictEqual(unknown.cutoff, { kind: "unknown-coverage" });
});

it("keeps a confirmed postponed game but excludes it from cutoff and projection", () => {
  const schedule = normalize(
    payload([
      {
        gameDate: "2026-01-10",
        games: [
          game({
            gameId: "0022600008",
            gameDateTimeUTC: null,
            gameStatusText: "PPD",
          }),
        ],
      },
      { gameDate: "2026-01-12", games: [] },
    ]),
  );

  const slate = evaluateSlate(schedule, "2026-01-10", new Date("2026-01-10T23:30:00Z"));
  assert.strictEqual(slate.games[0]?.gameId, "0022600008");
  assert.strictEqual(slate.games[0]?.status, "postponed");
  assert.deepStrictEqual(slate.fantasyGames, []);
  assert.deepStrictEqual(slate.cutoff, { kind: "no-scheduled-games" });
});

it("rejects malformed schedules and identifies dates beyond returned coverage", () => {
  assert.throws(() => normalize({}));
  const emptySchedule = normalize(payload([]));
  assert.strictEqual(
    evaluateSlate(emptySchedule, "2026-01-10", new Date("2026-01-10T00:00:00Z")).coverage,
    "unknown",
  );
  assert.throws(() => normalize(payload([{ gameDate: "2026-02-30", games: [] }])));
  assert.throws(() =>
    normalize(payload([{ gameDate: "2026-01-10", games: [game({ gameDateTimeUTC: undefined })] }])),
  );
  assert.throws(() =>
    normalize(payload([{ gameDate: "2026-01-10", games: [game({ gameId: "22600001" })] }])),
  );
  assert.throws(() =>
    normalize(
      payload([
        {
          gameDate: "2026-01-10",
          games: [game({ gameDateTimeUTC: "2026-02-30T25:00:00Z" })],
        },
      ]),
    ),
  );
  assert.throws(() =>
    normalize(
      payload([
        {
          gameDate: "2026-01-10",
          games: [game({ gameDateTimeUTC: "2026-02-30T01:00:00Z" })],
        },
      ]),
    ),
  );
});

it("rejects a schedule response whose league or season does not match the request", () => {
  const validPayload = payload([]);
  const mismatchedSeason = {
    leagueSchedule: {
      ...validPayload.leagueSchedule,
      seasonYear: "2024-25",
    },
  };
  const mismatchedLeague = {
    leagueSchedule: {
      ...validPayload.leagueSchedule,
      leagueId: "10",
    },
  };

  for (const response of [mismatchedSeason, mismatchedLeague]) {
    const decoded = Schema.decodeUnknownSync(NbaSchedulePayloadSchema)(response);
    assert.strictEqual(normalizeNbaSchedule(decoded, "2025-26").ok, false);
  }

  const legacyPayload = Schema.decodeUnknownSync(NbaSchedulePayloadSchema)({
    leagueSchedule: { gameDates: [] },
  });
  assert.strictEqual(normalizeNbaSchedule(legacyPayload, "2025-26").ok, true);
});

it("keeps leading zero game IDs and builds reusable team-game lookups", () => {
  const schedule = normalize(
    payload([
      {
        gameDate: "2026-01-10",
        games: [
          game({
            gameId: "0022600009",
            homeTeam: { teamId: "1610612744" },
            awayTeam: { teamId: 1610612745 },
          }),
        ],
      },
      { gameDate: "2026-01-12", games: [] },
    ]),
  );

  const teamGames = teamGamesOnDate(schedule, "2026-01-10", 1610612744);
  const rangeRead = readScheduleRange(
    schedule,
    { season: "2025-26", startDate: "2026-01-10", endDate: "2026-01-11" },
    new Date("2026-01-10T20:00:00Z"),
  );
  assert.strictEqual(teamGames.coverage, "verified");
  assert.strictEqual(teamGames.games[0]?.gameId, "0022600009");
  assert.deepStrictEqual(
    rangeRead.teamGamesById["1610612744"]?.map((item) => item.gameId),
    ["0022600009"],
  );
  assert.strictEqual(rangeRead.slates[1]?.coverage, "verified");
});

it("parses valid seasons and bounded inclusive date ranges through the schema", () => {
  assert.deepStrictEqual(
    Schema.decodeUnknownSync(ScheduleRangeSchema)({
      season: "2023-24",
      startDate: "2024-01-01",
      endDate: "2024-12-31",
    }),
    { season: "2023-24", startDate: "2024-01-01", endDate: "2024-12-31" },
  );
  assert.deepStrictEqual(
    Schema.decodeUnknownSync(ScheduleRangeSchema)({
      season: "2025-26",
      startDate: "2026-01-01",
      endDate: "2026-01-03",
    }),
    { season: "2025-26", startDate: "2026-01-01", endDate: "2026-01-03" },
  );
  assert.throws(() =>
    Schema.decodeUnknownSync(ScheduleRangeSchema)({
      season: "2025",
      startDate: "2026-01-03",
      endDate: "2026-01-01",
    }),
  );
  assert.throws(() =>
    Schema.decodeUnknownSync(ScheduleRangeSchema)({
      season: "2025-26",
      startDate: "2025-01-01",
      endDate: "2026-01-02",
    }),
  );
});
