import { uniformInt } from "pure-rand/distribution/uniformInt";
import { mersenne } from "pure-rand/generator/mersenne";
import { type PlayerStatVector, type Stat, statKeys } from "../player-stats";

export type PlayerDate = {
  readonly playerId: number;
  readonly gameDate: string;
};

export type Availability = PlayerDate & {
  readonly status: "expected" | "out" | "questionable";
};

export type PlayerHistory = {
  readonly playerId: number;
  readonly games: readonly PlayerStatVector[];
};

export type Counts = Record<Stat, bigint>;

export const record = <K extends string, V>(keys: readonly K[], value: (key: K) => V) =>
  Object.fromEntries(keys.map((key) => [key, value(key)])) as Record<K, V>;

export const counts = (line: PlayerStatVector, scale: bigint): Counts =>
  record(statKeys, (stat) => BigInt(line[stat]) * scale);

export const add = (total: Counts, line: Counts) => {
  for (const stat of statKeys) total[stat] += line[stat];
};

const gcd = (a: bigint, b: bigint): bigint => (b === 0n ? a : gcd(b, a % b));

// Scaling by the LCM lets the scorer compare sums of fractional player averages
// exactly, including ties such as 1/10 + 2/10 vs 3/10.
export const seasonAverage = (histories: readonly PlayerHistory[]) => {
  const scale = histories.reduce((denominator, { games }) => {
    const n = BigInt(games.length);
    return (denominator / gcd(denominator, n)) * n;
  }, 1n);
  return {
    scale,
    prepare: (games: readonly PlayerStatVector[]) => {
      const weight = scale / BigInt(games.length);
      const average = record(
        statKeys,
        (stat) => games.reduce((sum, game) => sum + BigInt(game[stat]), 0n) * weight,
      );
      return () => average;
    },
  };
};

export const wholeGameSampler = (seed: number) => {
  const rng = mersenne(seed);
  return {
    scale: 1n,
    prepare: (games: readonly PlayerStatVector[]) => {
      const rows = games.map((game) => counts(game, 1n));
      return () => {
        const row = rows[uniformInt(rng, 0, rows.length - 1)];
        if (!row) throw new RangeError("Expected a non-empty sample population.");
        return row;
      };
    },
  };
};

export type PlayerGame = PlayerDate & {
  readonly gameId: string;
  readonly draw: () => Counts;
  line: Counts;
};

export const samePlayerDate = (a: PlayerDate, b: PlayerDate) =>
  a.playerId === b.playerId && a.gameDate === b.gameDate;

export type Scenario = {
  readonly sit: PlayerDate | null;
  readonly availability: readonly Availability[];
};

// Later models can use teammate availability here. Both baselines leave every
// other player's drawn line unchanged when a questionable player sits.
export const project = (game: PlayerGame, scenario: Scenario) =>
  scenario.sit && samePlayerDate(game, scenario.sit) ? null : game.line;
