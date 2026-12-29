import { describe, expect, it } from "@effect/vitest";
import * as fc from "fast-check";
import type { PlayerStatVector } from "../player-stats";
import { scoreMatchup } from "./scoring";
import { type ComparisonInput, seasonAverageBenchmark, simulateComparison } from "./simulation";

const today = "2026-11-11";
const tomorrow = "2026-11-12";
const gameA = "0022600011";
const gameB = "0022600012";
const line = (stats: Partial<PlayerStatVector> = {}): PlayerStatVector => ({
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
  ...stats,
});
const history = (playerId: number, ...games: Partial<PlayerStatVector>[]) => ({
  playerId,
  games: games.map(line),
});
const start = (playerId: number, gameDate = today, gameId = gameA) => ({
  playerId,
  gameDate,
  gameIds: [gameId],
});
const offDay = (playerId: number) => ({ playerId, gameIds: [] });
const input = (overrides: Partial<ComparisonInput>): ComparisonInput => ({
  decisionDate: today,
  actuals: { user: line(), opponent: line() },
  fixed: { user: [], opponent: [] },
  candidates: [start(1), offDay(2)],
  histories: [],
  availability: [],
  ...overrides,
});

describe("nine-category scoring", () => {
  it("uses exact shooting comparisons, including products beyond safe integer precision", () => {
    const score = scoreMatchup(
      line({ fgm: 1_000_000_000, fga: 1_000_000_001, ftm: 4999, fta: 10000 }),
      line({ fgm: 999_999_999, fga: 1_000_000_000, ftm: 5000, fta: 10000 }),
    );
    expect(score.outcomes).toMatchObject({ "FG%": "win", "FT%": "loss" });
    expect(scoreMatchup(line({ fgm: 1, fga: 3 }), line({ fgm: 2, fga: 6 })).outcomes["FG%"]).toBe(
      "tie",
    );
  });

  it("awards any attempts against none, ties two empty lines and counts half wins", () => {
    const score = scoreMatchup(line({ fga: 1 }), line({ fta: 2 }));
    expect(score.outcomes).toMatchObject({ "FG%": "win", "FT%": "loss" });
    expect(scoreMatchup(line(), line())).toMatchObject({
      wins: 0,
      ties: 9,
      losses: 0,
      categoryWins: 4.5,
    });
  });

  it("combines actuals with both projections, reverses TO and distinguishes 4-3-2 from five wins", () => {
    const fixture = input({
      actuals: {
        user: line({ fgm: 1, fga: 9, ftm: 8, fta: 9, points: 10, rebounds: 1, turnovers: 1 }),
        opponent: line({
          fgm: 3,
          fga: 4,
          fta: 1,
          points: 6,
          rebounds: 2,
          assists: 2,
          turnovers: 3,
        }),
      },
      fixed: { user: [], opponent: [start(3)] },
      histories: [
        history(1, {
          fgm: 1,
          fga: 1,
          fta: 1,
          threePointersMade: 1,
          points: 3,
          assists: 2,
          turnovers: 1,
        }),
        history(3, { fga: 6, ftm: 2, fta: 2, points: 2, steals: 1 }),
      ],
    });
    const { reference } = simulateComparison(fixture, { seed: 0, trialCount: 1 });
    // FG: 2/10 vs 3/10. FT: 8/10 vs 2/3. Both reverse the projected-only result.
    expect(reference.ranking[0]).toMatchObject({
      playerId: 1,
      expectedCategoryWins: 5,
      matchupWinProbability: 1,
      atLeastFiveWinsProbability: 0,
      categoryProbabilities: {
        "FG%": { loss: 1 },
        "FT%": { win: 1 },
        "3PM": { win: 1 },
        PTS: { win: 1 },
        REB: { loss: 1 },
        AST: { tie: 1 },
        STL: { loss: 1 },
        BLK: { tie: 1 },
        TO: { win: 1 },
      },
      projection: { points: { mean: 3 }, fieldGoalPercentage: { mean: 1 } },
    });
    expect(reference.opponentProjection.points.mean).toBe(2);
    expect(reference.ranking[1]?.expectedCategoryWins).toBe(4);
    expect(reference.pairs[0]).toMatchObject({
      meanDifference: 1,
      categoryContributions: { "3PM": 0.5, AST: 0.5 },
      sampleStandardDeviation: null,
      standardError: null,
    });
    expect(seasonAverageBenchmark(fixture).reference).toEqual(reference);
  });
});

describe("paired forecasts", () => {
  it("replays distinct player-games, sharing the later start and opponent across three plans", () => {
    const fixture = input({
      fixed: { user: [start(1, tomorrow, gameB)], opponent: [start(3)] },
      candidates: [start(2), offDay(4), start(1)],
      histories: [
        history(1, {}, { assists: 2 }),
        history(2, {}, { blocks: 1 }),
        history(3, { assists: 1 }, { assists: 3 }),
      ],
    });
    const settings = { seed: 2026, trialCount: 4 };
    const result = simulateComparison(fixture, settings);
    expect(simulateComparison(fixture, settings)).toEqual(result);
    expect(result).toMatchObject({
      modelVersion: "uniform-whole-game-v1",
      scoringVersion: "nine-category-v1",
      ...settings,
    });
    // Row indices for (1,A), (1,B), (2,A), (3,A): 1000, 1110, 0111, 0000.
    // Plan 1 wins AST twice. Plans 2 and 4 share the same one AST win;
    // only plan 2 gets the two BLK wins. Differences (1 - 2): 1, -0.5, -0.5, 0.
    const { ranking, leaders, pairs, opponentProjection } = result.reference;
    expect(leaders).toEqual([1, 2]);
    expect(ranking.map((candidate) => candidate.expectedCategoryWins)).toEqual([4.5, 4.5, 4.25]);
    expect(ranking.map((candidate) => candidate.projection.assists.mean)).toEqual([2, 1, 1]);
    expect(ranking.map((candidate) => candidate.categoryProbabilities.AST.win)).toEqual([
      0.5, 0.25, 0.25,
    ]);
    expect(opponentProjection.assists.mean).toBe(1.5);
    expect(pairs).toHaveLength(3);
    expect(pairs[0]).toMatchObject({
      leftPlayerId: 1,
      rightPlayerId: 2,
      trialCount: 4,
      meanDifference: 0,
      categoryContributions: { AST: 0.25, BLK: -0.25 },
    });
    expect(pairs[0]?.sampleStandardDeviation).toBeCloseTo(Math.sqrt(0.5));
    expect(pairs[2]).toMatchObject({ leftPlayerId: 2, rightPlayerId: 4, meanDifference: 0.25 });
    expect(pairs[2]?.sampleStandardDeviation).toBeCloseTo(Math.sqrt(1 / 12));
  });

  it("preserves whole lines and summarizes only defined trial ratios and paired differences", () => {
    const fixture = input({
      histories: [
        history(
          1,
          {},
          { fga: 2, ftm: 1, fta: 2, points: 1, turnovers: 1 },
          { fgm: 4, fga: 4, points: 8 },
        ),
      ],
    });
    // Seed 6 draws rows 0, 1, 2. The category-win gaps against the off day are 0, 1, 1.
    const { reference } = simulateComparison(fixture, { seed: 6, trialCount: 3 });
    const [leader, other] = reference.ranking;
    expect(leader?.projection.points).toEqual({
      definedTrials: 3,
      mean: 3,
      sampleStandardDeviation: Math.sqrt(19),
    });
    expect(leader?.projection.fieldGoalPercentage).toEqual({
      definedTrials: 2,
      mean: 0.5,
      sampleStandardDeviation: Math.sqrt(0.5),
    });
    expect(leader?.projection.freeThrowPercentage).toEqual({
      definedTrials: 1,
      mean: 0.5,
      sampleStandardDeviation: null,
    });
    expect(other?.projection.fieldGoalPercentage).toEqual({
      definedTrials: 0,
      mean: null,
      sampleStandardDeviation: null,
    });
    expect(leader?.categoryProbabilities.TO).toEqual({ win: 0, tie: 2 / 3, loss: 1 / 3 });
    expect(leader?.matchupWinProbability).toBe(2 / 3);
    const [pair] = reference.pairs;
    expect(pair).toMatchObject({
      trialCount: 3,
      meanDifference: 2 / 3,
      categoryContributions: { "FG%": 1 / 3, "FT%": 1 / 6, PTS: 1 / 3, TO: -1 / 6 },
    });
    expect(pair?.sampleStandardDeviation).toBeCloseTo(Math.sqrt(1 / 3));
    expect(pair?.standardError).toBeCloseTo(1 / 3);
    expect(
      seasonAverageBenchmark(fixture).reference.ranking[0]?.projection.fieldGoalPercentage.mean,
    ).toBe(4 / 6);
  });

  it("cancels all shared variation when only the chosen player adds a guaranteed category", () => {
    const fixture = input({
      fixed: { user: [start(3)], opponent: [start(4)] },
      histories: [
        history(1, { blocks: 1 }),
        history(3, {}, { fgm: 1, fga: 1, points: 2, rebounds: 1, assists: 2 }),
        history(4, {}, { fgm: 2, fga: 2, points: 4, rebounds: 2, assists: 4 }),
      ],
    });
    const { ranking, pairs } = simulateComparison(fixture, { seed: 11, trialCount: 64 }).reference;
    expect(ranking[0]?.atLeastFiveWinsProbability).toBeGreaterThan(0);
    expect(ranking[0]?.atLeastFiveWinsProbability).toBeLessThan(1);
    expect(ranking[1]?.atLeastFiveWinsProbability).toBe(0);
    expect(pairs[0]).toMatchObject({
      meanDifference: 0.5,
      sampleStandardDeviation: 0,
      standardError: 0,
      categoryContributions: { BLK: 0.5 },
    });
  });

  it("scores one aggregate benchmark without rounding per-game averages or breaking exact ties", () => {
    const blanks = (n: number) => Array.from({ length: n }, () => ({}));
    const fixture = input({
      fixed: { user: [start(3)], opponent: [start(4)] },
      histories: [
        history(1, { fgm: 1, fga: 2, points: 2 }, ...blanks(9)),
        history(3, { fgm: 1, fga: 3, points: 2 }, ...blanks(4)),
        history(4, { fgm: 3, fga: 8, points: 6 }, ...blanks(9)),
      ],
    });
    const result = seasonAverageBenchmark(fixture);
    expect(result.modelVersion).toBe("season-average-v1");
    expect(result.trialCount).toBe(1);
    // 1/10 + 1/5 makes on 2/10 + 3/5 attempts; 2/10 + 2/5 points.
    expect(result.reference.ranking[0]).toMatchObject({
      playerId: 1,
      expectedCategoryWins: 4.5,
      categoryProbabilities: { "FG%": { tie: 1 }, PTS: { tie: 1 } },
      projection: { points: { mean: 0.6 }, fieldGoalPercentage: { mean: 3 / 8 } },
    });
  });
});

it("sits one relevant player/date at a time and leaves projected starters and other dates fixed", () => {
  const projected = { ...start(4), source: "projected" };
  const fixture = input({
    candidates: [start(1), start(2), start(5)],
    fixed: {
      user: [projected, start(1, tomorrow, gameB), start(4, tomorrow, gameB)],
      opponent: [start(3)],
    },
    availability: [
      { playerId: 1, gameDate: tomorrow, status: "questionable" },
      { playerId: 1, gameDate: today, status: "questionable" },
      { playerId: 2, gameDate: today, status: "expected" },
      { playerId: 3, gameDate: today, status: "questionable" },
      { playerId: 4, gameDate: today, status: "questionable" },
      { playerId: 4, gameDate: tomorrow, status: "out" },
      { playerId: 5, gameDate: today, status: "out" },
      { playerId: 6, gameDate: today, status: "questionable" }, // unused teammate
    ],
    histories: [
      history(1, { assists: 2, steals: 1 }),
      history(2, { blocks: 1 }),
      history(3, { assists: 2, steals: 1 }),
      history(4, { rebounds: 1 }),
      history(6, { rebounds: 10 }),
    ],
  });
  const { reference, sitScenarios } = simulateComparison(fixture, { seed: 42, trialCount: 3 });
  expect(reference.kind).toBe("all-questionable-play");
  expect(reference.leaders).toEqual([1]);
  expect(reference.ranking.map((candidate) => candidate.expectedCategoryWins)).toEqual([6, 5.5, 5]);
  expect(
    sitScenarios.map(({ sit, changesLeaders, leaders }) => [sit, changesLeaders, leaders]),
  ).toEqual([
    [{ playerId: 1, gameDate: today }, true, [2]],
    [{ playerId: 3, gameDate: today }, true, [2]],
    [{ playerId: 4, gameDate: today }, false, [1]],
    [{ playerId: 1, gameDate: tomorrow }, false, [1]],
  ]);
  const [candidateSits, opponentSits, projectedSits, laterSit] = sitScenarios;
  expect(candidateSits?.ranking.map((result) => result.projection.assists.mean)).toEqual([2, 2, 2]);
  expect(opponentSits?.opponentProjection.assists.mean).toBe(0);
  expect(reference.ranking[0]?.projection.rebounds.mean).toBe(1);
  expect(projectedSits?.ranking.map((result) => result.projection.rebounds.mean)).toEqual([
    0, 0, 0,
  ]);
  expect(laterSit?.ranking.map((result) => result.projection.assists.mean)).toEqual([2, 0, 0]);
});

it("flags a newly tied lead and reuses other draws across sit scenarios", () => {
  const fixture = input({
    fixed: { user: [start(3)], opponent: [] },
    histories: [history(1, { steals: 1 }), history(3, { assists: 2 }, { assists: 8 })],
    availability: [{ playerId: 1, gameDate: today, status: "questionable" }],
  });
  const { reference, sitScenarios } = simulateComparison(fixture, { seed: 0, trialCount: 17 });
  expect(reference.leaders).toEqual([1]);
  expect(sitScenarios[0]).toMatchObject({ changesLeaders: true, leaders: [1, 2] });
  expect(sitScenarios[0]?.ranking[0]?.projection).toEqual(reference.ranking[1]?.projection);
});

it("withholds results for missing required history, invalid settings or invalid candidate counts", () => {
  const settings = { seed: 1, trialCount: 1 };
  expect(() => simulateComparison(input({}), settings)).toThrow("history for player 1");
  expect(() => seasonAverageBenchmark(input({ histories: [history(1)] }))).toThrow(
    "history for player 1",
  );
  for (const candidates of [
    [start(1)],
    [start(1), start(1)],
    [1, 2, 3, 4].map((id) => start(id)),
  ]) {
    expect(() => simulateComparison(input({ candidates }), settings)).toThrow(
      "two or three distinct",
    );
  }
  expect(() => simulateComparison(input({}), { ...settings, seed: 2 ** 32 })).toThrow("seed");
  for (const trialCount of [0, 1.5, Number.POSITIVE_INFINITY]) {
    expect(() => simulateComparison(input({}), { ...settings, trialCount })).toThrow("trial count");
  }
});

it("preserves rankings, paired contributions and scenarios under candidate permutations", () => {
  const stat = fc.integer({ min: 0, max: 10 });
  const game = fc
    .record({ fgm: stat, misses: stat, rebounds: stat, turnovers: stat })
    .map(({ fgm, misses, rebounds, turnovers }) =>
      line({ fgm, fga: fgm + misses, points: 2 * fgm, rebounds, turnovers }),
    );
  const games = fc.array(game, { minLength: 1, maxLength: 5 });
  fc.assert(
    fc.property(
      fc.shuffledSubarray([1, 2, 3], { minLength: 2, maxLength: 3 }),
      fc.tuple(games, games, games, games),
      fc.integer({ min: 0, max: 0xffffffff }),
      fc.integer({ min: 1, max: 20 }),
      (players, rows, seed, trialCount) => {
        const candidates = players.map((id) => start(id));
        const fixture = input({
          candidates,
          fixed: { user: [start(1, tomorrow, gameB)], opponent: [start(4)] },
          histories: rows.map((games, index) => ({ playerId: index + 1, games })),
          availability: [{ playerId: 4, gameDate: today, status: "questionable" }],
        });
        const settings = { seed, trialCount };
        const result = simulateComparison(fixture, settings);
        const reordered = { ...fixture, candidates: [...candidates].reverse() };
        expect(simulateComparison(reordered, settings)).toEqual(result);
        for (const pair of result.reference.pairs) {
          const sum = Object.values(pair.categoryContributions).reduce((a, b) => a + b, 0);
          expect(sum).toBeCloseTo(pair.meanDifference, 12);
        }
      },
    ),
    { seed: 110026, numRuns: 40 },
  );
});
