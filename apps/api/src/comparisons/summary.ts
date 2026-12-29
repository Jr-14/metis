import { statKeys } from "../player-stats";
import { type Counts, record } from "./forecast";
import { type Category, categories, type MatchupScore } from "./scoring";

// Welford's recurrence keeps the sample variance without storing trial histories.
class Moments {
  private n = 0;
  private mean = 0;
  private squaredDeviations = 0;

  observe(value: number) {
    this.n++;
    const delta = value - this.mean;
    this.mean += delta / this.n;
    this.squaredDeviations += delta * (value - this.mean);
  }

  summary() {
    return {
      definedTrials: this.n,
      mean: this.n === 0 ? null : this.mean,
      sampleStandardDeviation: this.n < 2 ? null : Math.sqrt(this.squaredDeviations / (this.n - 1)),
    };
  }
}

const projectionKeys = [...statKeys, "fieldGoalPercentage", "freeThrowPercentage"] as const;

export const projectionStats = (scale: bigint) => {
  const stats = record(projectionKeys, () => new Moments());
  return {
    observe(line: Counts) {
      for (const stat of statKeys) stats[stat].observe(Number(line[stat]) / Number(scale));
      if (line.fga > 0n) stats.fieldGoalPercentage.observe(Number(line.fgm) / Number(line.fga));
      if (line.fta > 0n) stats.freeThrowPercentage.observe(Number(line.ftm) / Number(line.fta));
    },
    summary: () => record(projectionKeys, (key) => stats[key].summary()),
  };
};

export const candidateStats = (playerId: number, scale: bigint) => {
  const projection = projectionStats(scale);
  const counts = record(categories, () => ({ win: 0, tie: 0, loss: 0 }));
  let totalCategoryWins = 0;
  let lastCategoryWins = 0;
  let matchupWins = 0;
  let atLeastFive = 0;
  return {
    playerId,
    observe(line: Counts, score: MatchupScore) {
      projection.observe(line);
      for (const category of categories) counts[category][score.outcomes[category]]++;
      lastCategoryWins = score.categoryWins;
      totalCategoryWins += lastCategoryWins;
      if (score.wins > score.losses) matchupWins++;
      if (score.wins >= 5) atLeastFive++;
    },
    lastCategoryWins: () => lastCategoryWins,
    totalCategoryWins: () => totalCategoryWins,
    contribution: (category: Category) => counts[category].win + counts[category].tie / 2,
    summary: (trialCount: number) => ({
      playerId,
      expectedCategoryWins: totalCategoryWins / trialCount,
      matchupWinProbability: matchupWins / trialCount,
      atLeastFiveWinsProbability: atLeastFive / trialCount,
      categoryProbabilities: record(categories, (category) => ({
        win: counts[category].win / trialCount,
        tie: counts[category].tie / trialCount,
        loss: counts[category].loss / trialCount,
      })),
      projection: projection.summary(),
    }),
  };
};

type CandidateStats = ReturnType<typeof candidateStats>;

// Pairs retain a stable direction (lower NBA ID minus higher) across scenarios.
export const pairedStats = (candidates: readonly CandidateStats[]) =>
  candidates.flatMap((left, index) =>
    candidates.slice(index + 1).map((right) => {
      const differences = new Moments();
      return {
        observe() {
          differences.observe(left.lastCategoryWins() - right.lastCategoryWins());
        },
        summary() {
          const { definedTrials: trialCount, sampleStandardDeviation } = differences.summary();
          return {
            leftPlayerId: left.playerId,
            rightPlayerId: right.playerId,
            trialCount,
            meanDifference: (left.totalCategoryWins() - right.totalCategoryWins()) / trialCount,
            categoryContributions: record(
              categories,
              (category) =>
                (left.contribution(category) - right.contribution(category)) / trialCount,
            ),
            sampleStandardDeviation,
            standardError:
              sampleStandardDeviation === null
                ? null
                : sampleStandardDeviation / Math.sqrt(trialCount),
          };
        },
      };
    }),
  );
