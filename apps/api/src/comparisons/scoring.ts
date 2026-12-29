import type { Stat } from "../player-stats";

export const scoringVersion = "nine-category-v1";
export const categories = ["FG%", "FT%", "3PM", "PTS", "REB", "AST", "STL", "BLK", "TO"] as const;
export type Category = (typeof categories)[number];
export type Outcome = "win" | "tie" | "loss";

// Whole counts, or counts expressed in the same integer units on both sides
// (the point benchmark uses a common denominator for per-game averages).
type Count = number | bigint;
type Totals = Readonly<Record<Stat, Count>>;

const compare = (user: Count, opponent: Count): Outcome =>
  user > opponent ? "win" : user < opponent ? "loss" : "tie";

const shooting = (made: Count, attempted: Count, otherMade: Count, otherAttempted: Count) => {
  if (!attempted || !otherAttempted) return compare(attempted, otherAttempted);
  return compare(BigInt(made) * BigInt(otherAttempted), BigInt(otherMade) * BigInt(attempted));
};

/** Score the combined matchup totals from the user's perspective. */
export const scoreMatchup = (user: Totals, opponent: Totals) => {
  const outcomes: Record<Category, Outcome> = {
    "FG%": shooting(user.fgm, user.fga, opponent.fgm, opponent.fga),
    "FT%": shooting(user.ftm, user.fta, opponent.ftm, opponent.fta),
    "3PM": compare(user.threePointersMade, opponent.threePointersMade),
    PTS: compare(user.points, opponent.points),
    REB: compare(user.rebounds, opponent.rebounds),
    AST: compare(user.assists, opponent.assists),
    STL: compare(user.steals, opponent.steals),
    BLK: compare(user.blocks, opponent.blocks),
    TO: compare(opponent.turnovers, user.turnovers),
  };
  let wins = 0;
  let losses = 0;
  for (const category of categories) {
    if (outcomes[category] === "win") wins++;
    if (outcomes[category] === "loss") losses++;
  }
  const ties = categories.length - wins - losses;
  return { outcomes, wins, ties, losses, categoryWins: wins + ties / 2 };
};

export type MatchupScore = ReturnType<typeof scoreMatchup>;
