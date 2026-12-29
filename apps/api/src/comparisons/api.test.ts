import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { assert, expect, it } from "@effect/vitest";
import { type Actuals, defaultScoringSlotCounts, type LeagueSetupDraft } from "@metis/contracts";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { Effect } from "effect";
import { onTestFinished } from "vitest";
import { createApp } from "../app";
import { migrateDatabase } from "../db/migrate";
import { openDatabase } from "../db/persistence";
import { matchupComparisons, matchupLineupSlots } from "../db/schema";
import { ScheduleUnavailableError } from "../errors";

const matchupId = "00000000-0000-4000-8000-000000000101";
const requestKey = "00000000-0000-4000-8000-000000000201";
const decisionDate = "2027-01-02";
const nextDate = "2027-01-03";
const actualsDate = "2027-01-01";
const tipoff = "2027-01-02T18:00:00Z";
const playerIds = [11, 12, 13, 21, 22] as const;
const players = [
  ...[11, 12, 13].map((nbaPlayerId) => ({
    nbaPlayerId,
    displayName: `User ${nbaPlayerId}`,
    positions: ["PG", "SG", "SF", "PF", "C"] as const,
  })),
];
const opponents = [21, 22].map((nbaPlayerId) => ({
  nbaPlayerId,
  displayName: `Opponent ${nbaPlayerId}`,
  positions: ["PG", "SG", "SF", "PF", "C"] as const,
}));
const setup: LeagueSetupDraft = {
  scoringSlotCounts: defaultScoringSlotCounts,
  benchCount: 3,
  injuredListCount: 1,
  rosterPlayers: players,
};
const zero = {
  fgm: 0,
  fga: 0,
  ftm: 0,
  fta: 0,
  threePointersMade: 0,
  points: 0,
  rebounds: 0,
  assists: 0,
  steals: 0,
  blocks: 0,
  turnovers: 0,
};
const actuals = { throughDate: actualsDate, user: zero, opponent: zero };

const write = (method: string, body: unknown) => ({
  method,
  headers: { "content-type": "application/json" },
  body: JSON.stringify(body),
});

const schedulePayload = (
  gameId: string | null = "0022600001",
  gameStatusText = "7:00 PM ET",
  gameDateTimeUTC = tipoff,
) => ({
  leagueSchedule: {
    seasonYear: "2026-27",
    gameDates: [
      {
        gameDate: decisionDate,
        games: gameId
          ? [
              {
                gameId,
                gameDateTimeUTC,
                gameStatus: 1,
                gameStatusText,
                homeTeam: { teamId: 100 },
                awayTeam: { teamId: 200 },
              },
            ]
          : [],
      },
      { gameDate: nextDate, games: [] },
    ],
  },
});

type FixtureOptions = {
  readonly startTime?: string;
  readonly noGames?: boolean;
  readonly missingTeam?: number;
  readonly noHistory?: number;
  readonly startDate?: string;
  readonly savedActuals?: Actuals | null;
  readonly schedulePayloads?: readonly ReturnType<typeof schedulePayload>[];
  readonly onPlayerGameLog?: (setTime: (value: string) => void) => void | Promise<void>;
  readonly freezeAtCall?: number;
  readonly rejectSchedule?: boolean;
  readonly delayedGame?: boolean;
};

const fixture = (options: FixtureOptions = {}) => {
  let currentTime = options.startTime ?? "2027-01-02T17:00:00Z";
  let nowCalls = 0;
  let scheduleReads = 0;
  let onPlayerGameLog = options.onPlayerGameLog;
  const nbaRequests: string[] = [];
  const directory = mkdtempSync(join(tmpdir(), "metis-comparisons-"));
  const databasePath = join(directory, "metis.sqlite");
  const now = () => {
    nowCalls++;
    if (options.freezeAtCall !== undefined && nowCalls >= options.freezeAtCall) {
      currentTime = "2027-01-02T18:00:00Z";
    }
    return new Date(currentTime);
  };
  const fetchSchedule = (season: string) => {
    scheduleReads++;
    if (options.rejectSchedule) {
      return Effect.fail(new ScheduleUnavailableError({ message: "fixture schedule unavailable" }));
    }
    const current = options.schedulePayloads?.[scheduleReads - 1];
    const gameId = options.noGames
      ? null
      : (current?.leagueSchedule.gameDates[0]?.games[0]?.gameId ?? "0022600001");
    const payload =
      current ?? schedulePayload(gameId, options.delayedGame ? "Delayed" : "7:00 PM ET");
    return Effect.succeed({
      leagueSchedule: { ...payload.leagueSchedule, seasonYear: season },
    });
  };
  const fetchNba = async (request: Request | URL | string) => {
    const url = new URL(request instanceof Request ? request.url : request.toString());
    nbaRequests.push(url.pathname);
    if (url.pathname.endsWith("/stats/commonallplayers")) {
      return Response.json({
        resultSets: [
          {
            name: "CommonAllPlayers",
            headers: ["PERSON_ID", "DISPLAY_FIRST_LAST", "TEAM_ID", "TEAM_ABBREVIATION"],
            rowSet: playerIds.map((personId) => [
              personId,
              `Player ${personId}`,
              personId === options.missingTeam ? 0 : personId < 20 ? 100 : 200,
              personId === options.missingTeam ? "" : personId < 20 ? "HOM" : "AWY",
            ]),
          },
        ],
      });
    }
    if (url.pathname.endsWith("/stats/playergamelog")) {
      await onPlayerGameLog?.((value) => {
        currentTime = value;
      });
      const playerId = Number(url.searchParams.get("PlayerID"));
      return Response.json({
        resultSets: [
          {
            name: "PlayerGameLog",
            headers: [
              "PLAYER_ID",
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
              "TOV",
            ],
            rowSet:
              playerId === options.noHistory
                ? []
                : [
                    [
                      playerId,
                      "0022600000",
                      "JAN 1, 2027",
                      "30:00",
                      8,
                      15,
                      4,
                      5,
                      2,
                      playerId === 11 ? 30 : playerId === 12 ? 10 : 18,
                      7,
                      5,
                      1,
                      1,
                      2,
                    ],
                  ],
          },
        ],
      });
    }
    return Response.error();
  };
  const app = createApp(databasePath, { fetch: fetchNba, fetchSchedule, now });
  const client = openDatabase(databasePath);
  migrateDatabase(databasePath);
  onTestFinished(async () => {
    await app.dispose();
    client.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const path = `/api/matchups/${matchupId}`;
  const runPath = `${path}/comparisons`;
  const seed = async () => {
    assert.strictEqual((await app.request("/api/league-setup", write("PUT", setup))).status, 200);
    assert.strictEqual(
      (
        await app.request(
          "/api/matchups",
          write("POST", {
            id: matchupId,
            startDate: options.startDate ?? decisionDate,
            endDate: nextDate,
            opponentRoster: opponents,
            actuals: options.savedActuals === undefined ? actuals : options.savedActuals,
          }),
        )
      ).status,
      201,
    );
  };
  const run = async (changes: Record<string, unknown> = {}) => {
    const matchup = await (await app.request(path)).json();
    const slotId = (
      matchup as {
        template: { scoringSlots: Array<{ id: number; type: string }> };
      }
    ).template.scoringSlots.find(({ type }) => type === "PG")?.id;
    assert.isDefined(slotId);
    return app.request(
      runPath,
      write("POST", {
        requestKey,
        expectedRevision: 1,
        date: decisionDate,
        slotId,
        candidateIds: [11, 12],
        seed: 17,
        trialCount: 30,
        ...changes,
      }),
    );
  };
  return {
    app,
    client,
    databasePath,
    nbaRequests,
    get scheduleReads() {
      return scheduleReads;
    },
    run,
    runPath,
    seed,
    setTime: (value: string) => {
      currentTime = value;
    },
    setPlayerGameLogHook: (hook: FixtureOptions["onPlayerGameLog"]) => {
      onPlayerGameLog = hook;
    },
  };
};

it("runs, saves, lists, and reopens a self-contained comparison without upstream access", async () => {
  const f = fixture();
  await f.seed();
  const response = await f.run();
  assert.strictEqual(response.status, 201);
  const created = (await response.json()) as {
    kind: string;
    comparison: {
      id: string;
      snapshot: {
        schemaVersion: number;
        decision: { frozenAt: string; firstTipoffUTC: string };
        schedule: { slates: Array<{ gameDate: string; fantasyGames: Array<{ gameId: string }> }> };
        histories: Array<{ playerId: number; games: Array<{ gameDate: string }> }>;
        matchup: { actuals: Actuals };
        rules: { actualsAsOfDate: string; seed: number; trialCount: number };
        teamAssignments: Array<{ nbaPlayerId: number; teamId: number | null }>;
        candidate: { slot: { type: string }; players: Array<{ nbaPlayerId: number }> };
        lineups: {
          fixed: { user: Array<{ source: string }>; opponent: Array<{ source: string }> };
          candidates: Array<{ playerId: number; gameIds: string[] }>;
        };
        scenarios: Array<{ kind: string }>;
      };
      result: {
        seed: number;
        trialCount: number;
        reference: { ranking: Array<{ playerId: number }> };
      };
    };
  };
  expect(created.comparison.snapshot.schemaVersion).toBe(1);
  expect(created.kind).toBe("saved");
  expect(created.comparison.snapshot.matchup.actuals).toEqual(actuals);
  expect(created.comparison.snapshot.rules).toMatchObject({
    actualsAsOfDate: actualsDate,
    seed: 17,
    trialCount: 30,
  });
  expect(created.comparison.result).toMatchObject({ seed: 17, trialCount: 30 });
  expect(Date.parse(created.comparison.snapshot.decision.frozenAt)).toBeLessThan(
    Date.parse(tipoff),
  );
  expect(Date.parse(created.comparison.snapshot.decision.firstTipoffUTC)).toBe(Date.parse(tipoff));
  expect(created.comparison.snapshot.schedule.slates[0]?.fantasyGames).toMatchObject([
    { gameId: "0022600001" },
  ]);
  expect(
    created.comparison.snapshot.candidate.players.map(({ nbaPlayerId }) => nbaPlayerId),
  ).toEqual([11, 12]);
  expect(created.comparison.snapshot.candidate.slot.type).toBe("PG");
  expect(
    created.comparison.snapshot.teamAssignments.find(({ nbaPlayerId }) => nbaPlayerId === 11),
  ).toMatchObject({ teamId: 100, teamAbbreviation: "HOM" });
  expect(created.comparison.snapshot.lineups.fixed.user).toMatchObject([{ source: "projected" }]);
  expect(created.comparison.snapshot.lineups.fixed.opponent).toMatchObject([
    { source: "projected" },
    { source: "projected" },
  ]);
  expect(created.comparison.snapshot.lineups.candidates).toMatchObject([
    { playerId: 11, gameIds: ["0022600001"] },
    { playerId: 12, gameIds: ["0022600001"] },
  ]);
  expect(created.comparison.snapshot.scenarios).toEqual([{ kind: "all-questionable-play" }]);
  expect(created.comparison.snapshot.histories.map(({ playerId }) => playerId)).toEqual(
    expect.arrayContaining([11, 12, 13, 21, 22]),
  );
  for (const history of created.comparison.snapshot.histories) {
    expect(history.games.every(({ gameDate }) => gameDate <= actualsDate)).toBe(true);
  }
  expect(created.comparison.result.reference.ranking[0]?.playerId).toBe(11);
  expect(() =>
    f.client
      .prepare("UPDATE matchup_comparisons SET decision_date = ? WHERE id = ?")
      .run(nextDate, created.comparison.id),
  ).toThrow(/saved comparisons are immutable/);

  const retry = await f.run();
  expect(retry.status).toBe(200);
  const retried = (await retry.json()) as { comparison: { id: string } };
  expect(retried.comparison.id).toBe(created.comparison.id);
  expect((await f.run({ candidateIds: [12, 13] })).status).toBe(409);

  const list = await f.app.request(`${f.runPath}`);
  expect(list.status).toBe(200);
  expect(await list.json()).toMatchObject({
    comparisons: [
      {
        id: created.comparison.id,
        decisionDate,
        candidates: [{ nbaPlayerId: 11 }, { nbaPlayerId: 12 }],
      },
    ],
    hasMore: false,
  });

  const changedActuals = { ...actuals, throughDate: decisionDate, user: { ...zero, points: 75 } };
  const updated = await f.app.request(
    f.runPath.replace("/comparisons", ""),
    write("PUT", {
      expectedRevision: 1,
      actuals: changedActuals,
      opponentRoster: [opponents[1]],
    }),
  );
  expect(updated.status, JSON.stringify(await updated.json())).toBe(200);
  const revisedDay = await f.app.request(
    `${f.runPath.replace("/comparisons", "")}/days/${decisionDate}`,
    write("PATCH", {
      expectedRevision: 2,
      availability: [{ nbaPlayerId: 13, status: "out" }],
    }),
  );
  expect(revisedDay.status).toBe(200);
  expect((await f.run()).status).toBe(200);

  const offline = createApp(f.databasePath, {
    fetch: async () => {
      throw new Error("Saved comparison reads must not fetch NBA data.");
    },
    fetchSchedule: () => Effect.fail(new ScheduleUnavailableError({ message: "offline" })),
    now: () => new Date("2027-01-03T12:00:00Z"),
  });
  try {
    const detail = await offline.request(`${f.runPath}/${created.comparison.id}`);
    expect(detail.status).toBe(200);
    const reopened = await detail.json();
    expect(reopened).toEqual(created.comparison);
    expect((reopened as typeof created.comparison).snapshot).toEqual(created.comparison.snapshot);
    expect((await offline.request(f.runPath)).status).toBe(200);
    expect(
      (await offline.request(`${f.runPath}/00000000-0000-4000-8000-000000000202`)).status,
    ).toBe(404);
  } finally {
    await offline.dispose();
  }
});

it("blocks at and after tipoff, but lets a run finish after its inputs were frozen", async () => {
  for (const startTime of [tipoff, "2027-01-02T18:00:01Z"]) {
    const f = fixture({ startTime });
    await f.seed();
    const response = await f.run();
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({
      error: { code: "COMPARISON_LATE" },
    });
    expect(f.nbaRequests).toEqual([]);
  }

  const afterFreeze = fixture({ freezeAtCall: 8 });
  await afterFreeze.seed();
  const response = await afterFreeze.run();
  expect(response.status).toBe(201);
  const saved = (await response.json()) as {
    comparison: { snapshot: { decision: { frozenAt: string } } };
  };
  expect(Date.parse(saved.comparison.snapshot.decision.frozenAt)).toBeLessThan(Date.parse(tipoff));
});

it("keeps the original cutoff for delayed games and rejects conflicting saved lineups", async () => {
  const delayed = fixture({ startTime: tipoff, delayedGame: true });
  await delayed.seed();
  expect((await delayed.run()).status).toBe(409);

  const shifted = fixture({
    schedulePayloads: [
      schedulePayload("0022600001", "7:00 PM ET", tipoff),
      schedulePayload("0022600001", "7:00 PM ET", tipoff),
      schedulePayload("0022600001", "Delayed", "2027-01-02T19:00:00Z"),
    ],
    onPlayerGameLog: (setTime) => setTime("2027-01-02T18:30:00Z"),
  });
  await shifted.seed();
  const shiftedResponse = await shifted.run();
  expect(shiftedResponse.status).toBe(409);
  expect(await shiftedResponse.json()).toMatchObject({
    error: { code: "COMPARISON_LATE" },
  });

  const conflicting = fixture();
  await conflicting.seed();
  const matchup = (await (await conflicting.app.request(`/api/matchups/${matchupId}`)).json()) as {
    template: { scoringSlots: Array<{ id: number; type: string }> };
  };
  const pg = matchup.template.scoringSlots.find(({ type }) => type === "PG");
  assert.isDefined(pg);
  drizzle(conflicting.client)
    .insert(matchupLineupSlots)
    .values({
      matchupId,
      side: "user",
      date: decisionDate,
      slotId: pg.id,
      nbaPlayerId: 21,
    })
    .run();
  const lineupConflict = await conflicting.run();
  expect(lineupConflict.status).toBe(400);
  expect(await lineupConflict.json()).toMatchObject({
    error: { code: "VALIDATION_ERROR" },
  });
  expect(conflicting.scheduleReads).toBe(0);
});

it("rejects a run that crosses the first tipoff while collecting NBA inputs", async () => {
  const f = fixture({
    onPlayerGameLog: (setTime) => setTime(tipoff),
  });
  await f.seed();
  const response = await f.run();
  expect(response.status).toBe(409);
  expect(await response.json()).toMatchObject({ error: { code: "COMPARISON_LATE" } });
  expect(await (await f.app.request(f.runPath)).json()).toMatchObject({
    comparisons: [],
    hasMore: false,
  });
});

it("rejects a stale matchup revision and persists no partial comparison", async () => {
  const f = fixture();
  await f.seed();
  let changed = false;
  f.setPlayerGameLogHook(async () => {
    if (changed) return;
    changed = true;
    const update = await f.app.request(
      `/api/matchups/${matchupId}`,
      write("PUT", {
        expectedRevision: 1,
        actuals: { ...actuals, throughDate: decisionDate },
        opponentRoster: opponents,
      }),
    );
    expect(update.status).toBe(200);
  });
  const response = await f.run();
  expect(response.status).toBe(409);
  expect(await response.json()).toMatchObject({ error: { code: "MATCHUP_CONFLICT" } });
  expect(await (await f.app.request(f.runPath)).json()).toMatchObject({
    comparisons: [],
    hasMore: false,
  });
});

it("reconciles changed projection schedules and freezes the final schedule", async () => {
  const f = fixture({
    schedulePayloads: [
      schedulePayload("0022600001"),
      schedulePayload("0022600001"),
      schedulePayload("0022600002"),
      schedulePayload("0022600002"),
    ],
  });
  await f.seed();
  const response = await f.run();
  expect(response.status).toBe(201);
  const saved = (await response.json()) as {
    comparison: {
      snapshot: {
        schedule: { slates: Array<{ fantasyGames: Array<{ gameId: string }> }> };
        lineups: { candidates: Array<{ gameIds: string[] }> };
      };
    };
  };
  expect(f.scheduleReads).toBe(4);
  expect(saved.comparison.snapshot.schedule.slates[0]?.fantasyGames).toMatchObject([
    { gameId: "0022600002" },
  ]);
  expect(saved.comparison.snapshot.lineups.candidates[0]?.gameIds).toEqual(["0022600002"]);
});

it("returns a no-start-decision for a verified empty slate without gathering NBA data", async () => {
  const f = fixture({ noGames: true });
  await f.seed();
  const response = await f.run();
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({ kind: "no-start-decision", date: decisionDate });
  expect(f.nbaRequests).toEqual([]);
  expect(await (await f.app.request(f.runPath)).json()).toMatchObject({
    comparisons: [],
    hasMore: false,
  });
});

it("reports missing or stale actuals, invalid candidates, schedule failure, and NBA data gaps", async () => {
  const stale = fixture({
    startDate: "2026-12-31",
    savedActuals: { ...actuals, throughDate: "2026-12-31" },
  });
  await stale.seed();
  const staleResponse = await stale.run();
  expect(staleResponse.status).toBe(409);
  expect(await staleResponse.json()).toMatchObject({
    error: { code: "COMPARISON_ACTUALS_REQUIRED" },
  });

  const missingActuals = fixture({ savedActuals: null });
  await missingActuals.seed();
  expect((await missingActuals.run()).status).toBe(409);
  expect(missingActuals.scheduleReads).toBe(0);

  const missing = fixture({ missingTeam: 11 });
  await missing.seed();
  const missingTeam = await missing.run();
  expect(missingTeam.status).toBe(409);
  expect(await missingTeam.json()).toMatchObject({
    error: { code: "COMPARISON_DATA_GAP" },
  });
  expect(await (await missing.app.request(missing.runPath)).json()).toMatchObject({
    comparisons: [],
  });

  const noHistory = fixture({ noHistory: 11 });
  await noHistory.seed();
  expect((await noHistory.run()).status).toBe(409);
  expect(await (await noHistory.app.request(noHistory.runPath)).json()).toMatchObject({
    comparisons: [],
  });

  const unavailable = fixture({ rejectSchedule: true });
  await unavailable.seed();
  expect((await unavailable.run()).status).toBe(503);
});

it("rolls back an unsuccessful immutable snapshot/result write", async () => {
  const f = fixture();
  await f.seed();
  f.client.exec(`CREATE TRIGGER reject_saved_comparison BEFORE INSERT ON matchup_comparisons
    BEGIN SELECT RAISE(ABORT, 'test failure'); END`);
  const response = await f.run();
  expect(response.status).toBe(500);
  expect(await (await f.app.request(f.runPath)).json()).toMatchObject({
    comparisons: [],
    hasMore: false,
  });
  expect(drizzle(f.client).select().from(matchupComparisons).all()).toEqual([]);
});

it("validates run request fields before starting the workflow", async () => {
  const f = fixture();
  await f.seed();
  for (const invalid of [
    { candidateIds: [11] },
    { candidateIds: [11, 11] },
    { candidateIds: [11, 21] },
    { candidateIds: [11, 12, 13, 14] },
    { seed: -1 },
    { trialCount: 20_001 },
    { hidden: true },
  ]) {
    const response = await f.run(invalid);
    expect(response.status, JSON.stringify(invalid)).toBe(400);
  }
  expect(f.scheduleReads).toBe(0);
});
