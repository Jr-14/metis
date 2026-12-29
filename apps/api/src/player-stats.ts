export const statKeys = [
  "fgm",
  "fga",
  "ftm",
  "fta",
  "threePointersMade",
  "points",
  "rebounds",
  "assists",
  "steals",
  "blocks",
  "turnovers",
] as const;

export type Stat = (typeof statKeys)[number];
export type PlayerStatVector = Readonly<Record<Stat, number>>;
