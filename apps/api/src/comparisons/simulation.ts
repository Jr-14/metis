import { type PlayerStatVector, statKeys } from "../player-stats";
import {
  type Availability,
  add,
  type Counts,
  counts,
  type PlayerDate,
  type PlayerGame,
  type PlayerHistory,
  project,
  record,
  type Scenario,
  samePlayerDate,
  seasonAverage,
  wholeGameSampler,
} from "./forecast";
import { scoreMatchup, scoringVersion } from "./scoring";
import { candidateStats, pairedStats, projectionStats } from "./summary";

type Candidate = {
  readonly playerId: number;
  /** Scheduled fantasy games on the decision date. Empty for a confirmed off day. */
  readonly gameIds: readonly string[];
};

type Start = Candidate & PlayerDate;

/** Validated lineup assignments and eligible current-season rows, in frozen order. */
export type ComparisonInput = {
  readonly decisionDate: string;
  readonly actuals: { readonly user: PlayerStatVector; readonly opponent: PlayerStatVector };
  readonly fixed: { readonly user: readonly Start[]; readonly opponent: readonly Start[] };
  readonly candidates: readonly Candidate[];
  readonly histories: readonly PlayerHistory[];
  readonly availability: readonly Availability[];
};

export type SimulationSettings = {
  readonly seed: number;
  readonly trialCount: number;
};

const zero = record(statKeys, () => 0n);

const compareText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

const preparePlan = (input: ComparisonInput, seed: number | null) => {
  const candidates = input.candidates
    .map((candidate) => ({ ...candidate, gameDate: input.decisionDate }))
    .sort((a, b) => a.playerId - b.playerId);
  if (
    candidates.length < 2 ||
    candidates.length > 3 ||
    new Set(candidates.map((candidate) => candidate.playerId)).size !== candidates.length
  ) {
    throw new RangeError("A comparison requires two or three distinct candidates.");
  }

  const isPlaying = (start: Start) =>
    start.gameIds.length > 0 &&
    !input.availability.some((entry) => entry.status === "out" && samePlayerDate(start, entry));
  const active = [...input.fixed.user, ...input.fixed.opponent, ...candidates].filter(isPlaying);
  const needed = new Set(active.map((start) => start.playerId));
  const histories = input.histories.filter(
    ({ playerId, games }) => needed.has(playerId) && games.length > 0,
  );
  const forecast = seed === null ? seasonAverage(histories) : wholeGameSampler(seed);
  const draws = new Map(
    histories.map(({ playerId, games }) => [playerId, forecast.prepare(games)]),
  );

  // Intern each scheduled player-game once. All assignments refer to the same
  // trial value, even when the same player has another start later in the week.
  const games = new Map<string, PlayerGame>();
  const resolve = (start: Start) => {
    if (!isPlaying(start)) return [];
    const { playerId, gameDate } = start;
    const draw = draws.get(playerId);
    if (!draw) throw new RangeError(`Missing eligible history for player ${playerId}.`);
    return start.gameIds.map((gameId) => {
      const key = `${playerId}:${gameId}`;
      const existing = games.get(key);
      if (existing) return existing;
      const game = { playerId, gameId, gameDate, draw, line: zero };
      games.set(key, game);
      return game;
    });
  };

  const user = input.fixed.user.flatMap(resolve);
  const opponent = input.fixed.opponent.flatMap(resolve);
  const choices = candidates.map((start) => ({ playerId: start.playerId, games: resolve(start) }));
  const sits = input.availability
    .filter(
      (entry) =>
        entry.status === "questionable" && active.some((start) => samePlayerDate(start, entry)),
    )
    .map(({ playerId, gameDate }) => ({ playerId, gameDate }))
    .sort((a, b) => compareText(a.gameDate, b.gameDate) || a.playerId - b.playerId);
  return {
    user,
    opponent,
    choices,
    sits,
    games: [...games.values()].sort(
      (a, b) => a.playerId - b.playerId || compareText(a.gameId, b.gameId),
    ),
    scale: forecast.scale,
    actuals: {
      user: counts(input.actuals.user, forecast.scale),
      opponent: counts(input.actuals.opponent, forecast.scale),
    },
  };
};

const evaluateScenario = (plan: ReturnType<typeof preparePlan>, scenario: Scenario) => {
  const opponent = projectionStats(plan.scale);
  const choices = plan.choices.map(({ playerId, games }) => ({
    games,
    stats: candidateStats(playerId, plan.scale),
  }));
  const pairs = pairedStats(choices.map((choice) => choice.stats));
  const projectGames = (games: readonly PlayerGame[], base: Counts = zero) => {
    const total = { ...base };
    for (const game of games) {
      const line = project(game, scenario);
      if (line) add(total, line);
    }
    return total;
  };

  return {
    observe() {
      const fixed = projectGames(plan.user);
      const other = projectGames(plan.opponent);
      opponent.observe(other);
      add(other, plan.actuals.opponent);
      for (const { games, stats } of choices) {
        const projection = projectGames(games, fixed);
        const combined = { ...projection };
        add(combined, plan.actuals.user);
        stats.observe(projection, scoreMatchup(combined, other));
      }
      for (const pair of pairs) pair.observe();
    },
    summary(trialCount: number) {
      const ranking = choices
        .map(({ stats }) => stats.summary(trialCount))
        .sort((a, b) => b.expectedCategoryWins - a.expectedCategoryWins || a.playerId - b.playerId);
      return {
        ranking,
        leaders: ranking
          .filter(
            (candidate) => candidate.expectedCategoryWins === ranking[0]?.expectedCategoryWins,
          )
          .map((candidate) => candidate.playerId),
        pairs: pairs.map((pair) => pair.summary()),
        opponentProjection: opponent.summary(),
      };
    },
  };
};

const evaluate = (input: ComparisonInput, seed: number | null, trialCount: number) => {
  const plan = preparePlan(input, seed);
  const scenario = (sit: PlayerDate | null) =>
    evaluateScenario(plan, { sit, availability: input.availability });
  const allPlay = scenario(null);
  const sits = plan.sits.map((sit) => ({ sit, stats: scenario(sit) }));

  for (let trial = 0; trial < trialCount; trial++) {
    for (const game of plan.games) game.line = game.draw();
    allPlay.observe();
    for (const { stats } of sits) stats.observe();
  }

  const reference = { kind: "all-questionable-play" as const, ...allPlay.summary(trialCount) };
  const sitScenarios = sits.map(({ sit, stats }) => {
    const result = stats.summary(trialCount);
    const changesLeaders =
      reference.leaders.length !== result.leaders.length ||
      result.leaders.some((id, index) => id !== reference.leaders[index]);
    return { sit, changesLeaders, ...result };
  });
  return { scoringVersion, trialCount, reference, sitScenarios };
};

export const simulateComparison = (
  input: ComparisonInput,
  { seed, trialCount }: SimulationSettings,
) => {
  if (!Number.isInteger(seed) || seed < 0 || seed > 0xffffffff) {
    throw new RangeError("The seed must be an unsigned 32-bit integer.");
  }
  if (!Number.isSafeInteger(trialCount) || trialCount < 1) {
    throw new RangeError("The trial count must be a positive integer.");
  }
  return {
    modelVersion: "uniform-whole-game-v1",
    seed,
    ...evaluate(input, seed, trialCount),
  };
};

/** One deterministic outcome per plan and scenario; its 0/1 results are point scores. */
export const seasonAverageBenchmark = (input: ComparisonInput) => ({
  modelVersion: "season-average-v1",
  ...evaluate(input, null, 1),
});
