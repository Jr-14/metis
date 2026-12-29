import { expect, it } from "@effect/vitest";
import {
  type AvailabilityStatus,
  type DailyLineup,
  type LineupChoice,
  lineupSides,
  type YahooPosition,
} from "@metis/contracts";
import { Effect, Layer } from "effect";
import { MatchupConflict, ScheduleUnavailableError, ValidationError } from "../errors";
import { DailyLineupService } from "../matchups/daily-service";
import { calculatePlayerSeasonStats } from "../nba/player-game-log";
import { NbaService } from "../nba/service";
import { ScheduleService } from "../schedule/service";
import { type LineupRequest, planLineups } from "./lineup-service";

const today = "2027-01-01";
const tomorrow = "2027-01-02";
const yesterday = "2026-12-31";
const gameA = "0022600001";
const gameB = "0022600002";
const request: LineupRequest = {
  id: "00000000-0000-4000-8000-000000000001",
  date: today,
  expectedRevision: 3,
  slotId: 1,
  candidateIds: [1, 2, 3],
};
const player = (nbaPlayerId: number, points: number, ...positions: YahooPosition[]) => ({
  nbaPlayerId,
  displayName: `Player ${nbaPlayerId}`,
  positions,
  points,
});
const matchup = {
  id: request.id,
  revision: request.expectedRevision,
  startDate: yesterday,
  endDate: tomorrow,
  starterConflicts: [],
  template: {
    scoringSlots: [
      { id: 1, type: "G", ordinal: 1 },
      { id: 2, type: "PG", ordinal: 1 },
      { id: 3, type: "SG", ordinal: 1 },
      { id: 4, type: "F", ordinal: 1 },
      { id: 5, type: "C", ordinal: 1 },
    ],
    rosterPlayers: [
      player(1, 30, "PG"),
      player(2, 29, "SG"),
      player(3, 28, "PG"),
      player(4, 18, "PG", "SG"),
      player(5, 4, "PG"),
      player(6, 35, "SG"),
      player(7, 40, "SG"),
      player(8, 2, "SF"),
      player(9, 25, "PF"),
      player(10, 7, "C"),
    ],
  },
  opponentRoster: [
    player(21, 20, "PG", "SG"),
    player(22, 10, "PG"),
    player(23, 5, "SG"),
    player(24, 8, "C"),
  ],
} satisfies DailyLineup["matchup"];

type Choices = Readonly<Record<number, number | null>>;
const day = (
  date: string,
  user: Choices = {},
  opponent: Choices = {},
  statuses: Readonly<Record<number, AvailabilityStatus>> = {},
): DailyLineup => ({
  matchup,
  date,
  slots: lineupSides.flatMap((side) =>
    matchup.template.scoringSlots.map(({ id: slotId }): LineupChoice => {
      const nbaPlayerId = (side === "user" ? user : opponent)[slotId];
      if (nbaPlayerId === undefined) return { side, slotId, state: "unset" };
      if (nbaPlayerId === null) return { side, slotId, state: "empty" };
      return { side, slotId, state: "assigned", nbaPlayerId };
    }),
  ),
  availability: Object.entries(statuses).map(([id, status]) => ({
    nbaPlayerId: Number(id),
    status,
    displayName: `Player ${id}`,
    teamId: null,
  })),
});
const first = day(
  today,
  { 1: 1, 4: 8, 5: null },
  { 1: 23, 5: 24 },
  { 4: "questionable", 6: "out", 99: "questionable" },
);
const last = day(tomorrow, {}, {}, { 22: "expected" });

const slate = (gameDate: string, gameId: string, utcDate: string) => ({
  gameDate,
  games: [
    {
      gameId,
      gameDateTimeUTC: `${utcDate}T02:00:00Z`,
      gameStatus: 1,
      gameStatusText: "9 pm ET",
      homeTeam: { teamId: 100 },
      awayTeam: { teamId: 200 },
    },
  ],
});
const openingSlate = slate(today, gameA, tomorrow);
const slates = [openingSlate, slate(tomorrow, gameB, "2027-01-03")];

const fixture = ({
  days = [first, last],
  gameDates = slates,
  missingTeam,
  noHistory,
  assists = {},
}: {
  readonly days?: readonly DailyLineup[];
  readonly gameDates?: typeof slates;
  readonly missingTeam?: number;
  readonly noHistory?: number;
  readonly assists?: Readonly<Record<number, number>>;
} = {}) => {
  const reads: string[] = [];
  const schedules: string[] = [];
  const directories: string[] = [];
  const histories: number[] = [];
  const players = [...matchup.template.rosterPlayers, ...matchup.opponentRoster];
  const layer = Layer.mergeAll(
    Layer.succeed(DailyLineupService, {
      read: ({ id, date }) => {
        reads.push(date);
        const saved = days.find((day) => day.date === date && day.matchup.id === id);
        return saved ? Effect.succeed(saved) : Effect.die(`Unexpected read for ${date}`);
      },
      teammates: () => Effect.die("Unexpected teammate lookup"),
      update: () => Effect.die("Unexpected lineup write"),
    }),
    ScheduleService.layer({
      now: () => new Date(`${today}T12:00:00Z`),
      fetchSchedule: (season) => {
        schedules.push(season);
        return Effect.succeed({ leagueSchedule: { seasonYear: "2026-27", gameDates } });
      },
    }),
    Layer.succeed(NbaService, {
      getPlayerDirectory: (season) => {
        directories.push(season);
        return Effect.succeed(
          players.map(({ nbaPlayerId: personId, displayName }) => ({
            personId,
            displayFirstLast: displayName,
            teamAbbreviation: null,
            teamId:
              personId === missingTeam
                ? null
                : [7, 24].includes(personId)
                  ? 300
                  : personId < 20
                    ? 100
                    : 200,
          })),
        );
      },
      getPlayerSeasonStats: (playerId, season, asOf) => {
        histories.push(playerId);
        const player = players.find((p) => p.nbaPlayerId === playerId);
        if (!player) return Effect.die("Unknown fixture player");
        const row = {
          playerId,
          gameId: "0022600000",
          gameDate: yesterday,
          minutes: 30,
          fgm: 0,
          fga: 0,
          ftm: 0,
          fta: 0,
          threePointersMade: 0,
          points: player.points,
          rebounds: 0,
          assists: assists[playerId] ?? 0,
          steals: 0,
          blocks: 0,
          turnovers: 0,
        };
        return Effect.succeed(
          calculatePlayerSeasonStats(playerId, season, asOf, [
            ...(playerId === noHistory ? [] : [row]),
            { ...row, gameId: gameA, gameDate: today, points: 100 },
          ]),
        );
      },
      searchPlayers: () => Effect.die("Unexpected search"),
      getTeamRoster: () => Effect.die("Unexpected teammate lookup"),
    }),
  );
  return {
    reads,
    schedules,
    directories,
    histories,
    plan: (changes: Partial<LineupRequest> = {}) =>
      planLineups({ ...request, ...changes }).pipe(Effect.provide(layer)),
  };
};

it.effect("fills both flexible lineups once and varies only the requested user start", () =>
  Effect.gen(function* () {
    const f = fixture();
    const plan = yield* f.plan();
    expect(f.reads).toEqual([today, tomorrow]);
    expect(f.schedules).toEqual(["2026-27"]);
    expect(f.directories).toEqual(["2026-27"]);
    expect(f.histories.sort((a, b) => a - b)).toEqual([
      1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 21, 22, 23, 24,
    ]);
    for (const history of plan.histories) {
      expect(history).toMatchObject({ season: "2026-27", asOfDate: yesterday, gamesPlayed: 1 });
      expect(history.games[0]?.gameDate).toBe(yesterday);
    }
    const start = (slotId: number, playerId: number, source = "projected", gameDate = today) => ({
      slotId,
      playerId,
      source,
      gameDate,
      gameIds: playerId === 24 ? [] : [gameDate === today ? gameA : gameB],
    });
    // First-fit puts 4 at PG and loses the SG start. Candidates are unavailable elsewhere today.
    expect(plan.fixed.user).toEqual([
      start(2, 5),
      start(3, 4),
      start(4, 8, "manual"),
      start(1, 6, "projected", tomorrow),
      start(2, 1, "projected", tomorrow),
      start(3, 2, "projected", tomorrow),
      start(4, 9, "projected", tomorrow),
      start(5, 10, "projected", tomorrow),
    ]);
    expect(plan.fixed.opponent).toEqual([
      start(1, 23, "manual"),
      start(2, 22),
      start(3, 21),
      start(5, 24, "manual"),
      start(1, 21, "projected", tomorrow),
      start(2, 22, "projected", tomorrow),
      start(3, 23, "projected", tomorrow),
    ]);
    expect(plan.candidates).toEqual([1, 2, 3].map((id) => start(1, id, "candidate")));
    expect(plan.availability).toEqual([
      { playerId: 4, gameDate: today, status: "questionable" },
      { playerId: 6, gameDate: today, status: "out" },
      { playerId: 99, gameDate: today, status: "questionable" },
      { playerId: 22, gameDate: tomorrow, status: "expected" },
    ]);
    expect(yield* f.plan()).toEqual(plan);
    expect(yield* f.plan({ candidateIds: [3, 1, 2] })).toEqual(plan);
  }),
);

it.effect("uses both full rosters for the reference, excluding unusable bench history", () =>
  Effect.gen(function* () {
    // 8 has 5 assists; 9 has 23 more points. The opponent's off-day player
    // widens the assist distribution enough for 9 to win the open F slot.
    const assists = { 8: 5, 24: 20 };
    const withOpponent = yield* fixture({ assists }).plan();
    const withoutHistory = yield* fixture({ assists, noHistory: 24 }).plan();
    const forward = (plan: typeof withOpponent) =>
      plan.fixed.user.find((s) => s.gameDate === tomorrow && s.slotId === 4)?.playerId;
    expect(forward(withOpponent)).toBe(9);
    expect(forward(withoutHistory)).toBe(8);
  }),
);

it.effect("keeps zero-production candidates and manual starts without requiring history", () =>
  Effect.gen(function* () {
    const f = fixture({
      days: [
        day(
          today,
          { 2: null, 3: 6, 4: null, 5: null },
          { 1: 23, 2: null, 3: null },
          { 1: "out", 6: "out", 23: "out" },
        ),
        last,
      ],
      gameDates: [openingSlate, { gameDate: tomorrow, games: [] }],
      missingTeam: 23,
    });
    const plan = yield* f.plan({ candidateIds: [1, 7] });
    expect(plan.candidates).toMatchObject([
      { playerId: 1, gameIds: [gameA] },
      { playerId: 7, gameIds: [] },
    ]);
    expect(plan.fixed.user.find((s) => s.slotId === 3)).toMatchObject({
      source: "manual",
      playerId: 6,
      gameIds: [gameA],
    });
    expect(plan.fixed.opponent.find((s) => s.slotId === 1)).toMatchObject({
      source: "manual",
      playerId: 23,
      gameIds: [],
    });
    expect(
      plan.availability.filter((entry) => entry.status === "out").map((entry) => entry.playerId),
    ).toEqual([1, 6, 23]);
    for (const id of [1, 6, 7, 23, 24]) expect(f.histories).not.toContain(id);
  }),
);

it.effect("rejects invalid slot and candidate choices before collecting NBA data", () =>
  Effect.gen(function* () {
    const f = fixture();
    for (const change of [
      { slotId: 99 },
      { candidateIds: [1] },
      { candidateIds: [1, 2, 3, 4] },
      { candidateIds: [1, 1] },
      { candidateIds: [1, 21] },
      { candidateIds: [1, 9] },
    ]) {
      expect(yield* Effect.flip(f.plan(change))).toBeInstanceOf(ValidationError);
    }
    expect(f.schedules).toEqual([]);
    const saved = fixture({ days: [day(today, { 2: 1 }), last] });
    expect(yield* Effect.flip(saved.plan())).toMatchObject({
      _tag: "ValidationError",
      message: expect.stringContaining("already assigned"),
    });
    expect(saved.schedules).toEqual([]);
  }),
);

it.effect(
  "reports gaps for candidates, manual starts and eligible auto-fill players on either side",
  () =>
    Effect.gen(function* () {
      for (const [playerId, side, gameDate] of [
        [1, "user", today],
        [8, "user", today],
        [4, "user", today],
        [21, "opponent", today],
        [23, "opponent", today],
        [6, "user", tomorrow],
      ] as const) {
        for (const reason of ["team", "history"] as const) {
          const f = fixture(
            reason === "team" ? { missingTeam: playerId } : { noHistory: playerId },
          );
          const error = yield* Effect.flip(f.plan());
          expect(error).toMatchObject({ _tag: "LineupDataGap", playerId, side, gameDate, reason });
          expect(error.message).toContain(`NBA ID ${playerId}`);
          if (reason === "team") expect(f.histories).toEqual([]);
        }
      }
    }),
);

it.effect("blocks unknown later coverage, stale revisions and conflicting saved starters", () =>
  Effect.gen(function* () {
    const unknown = fixture({ gameDates: [openingSlate] });
    expect(yield* Effect.flip(unknown.plan())).toBeInstanceOf(ScheduleUnavailableError);
    const stale = fixture({ days: [first, { ...last, matchup: { ...matchup, revision: 4 } }] });
    expect(yield* Effect.flip(stale.plan())).toBeInstanceOf(MatchupConflict);
    const conflict = fixture({ days: [first, day(tomorrow, {}, { 2: 23 })] });
    expect(yield* Effect.flip(conflict.plan())).toMatchObject({
      _tag: "ValidationError",
      message: expect.stringContaining(tomorrow),
    });
    for (const f of [unknown, stale, conflict]) expect(f.directories).toEqual([]);
  }),
);
