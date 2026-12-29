import type { PlayerStatVector, Stat } from "../player-stats";
import { type Category, categories } from "./scoring";

type SeasonAverage = {
  readonly playerId: number;
  readonly perGameAverages: PlayerStatVector;
};

/** One reference population and one equally weighted z-score per category. */
export const seasonScores = (averages: readonly SeasonAverage[]) => {
  if (!averages.length) return new Map<number, number>();
  const players = [...averages].sort((a, b) => a.playerId - b.playerId);
  const total = (stat: Stat) =>
    players.reduce((sum, player) => sum + player.perGameAverages[stat], 0);
  const fga = total("fga");
  const fta = total("fta");
  const fg = fga ? total("fgm") / fga : 0;
  const ft = fta ? total("ftm") / fta : 0;
  // Makes above the pooled rate give more weight to higher-volume shooters.
  const value: Record<Category, (line: PlayerStatVector) => number> = {
    "FG%": (line) => line.fgm - fg * line.fga,
    "FT%": (line) => line.ftm - ft * line.fta,
    "3PM": (line) => line.threePointersMade,
    PTS: (line) => line.points,
    REB: (line) => line.rebounds,
    AST: (line) => line.assists,
    STL: (line) => line.steals,
    BLK: (line) => line.blocks,
    TO: (line) => -line.turnovers,
  };
  const scores = new Map(players.map(({ playerId }) => [playerId, 0]));
  for (const category of categories) {
    const values = players.map(({ perGameAverages }) => value[category](perGameAverages));
    const mean = values.reduce((sum, x) => sum + x, 0) / values.length;
    const variance = values.reduce((sum, x) => sum + (x - mean) ** 2, 0) / values.length;
    const deviation = Math.sqrt(variance);
    // Identical shooting rates can leave tiny floating-point residuals.
    if (deviation < 1e-12) continue;
    for (const { playerId, perGameAverages } of players) {
      const z = (value[category](perGameAverages) - mean) / deviation;
      scores.set(playerId, (scores.get(playerId) ?? 0) + z);
    }
  }
  return scores;
};
