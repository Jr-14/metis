export type ScheduleRange = {
  readonly season: string;
  readonly startDate: string;
  readonly endDate: string;
};

export type ScheduleGameStatus = "scheduled" | "in-progress" | "final" | "postponed" | "cancelled";

export type ScheduleGame = {
  readonly gameDate: string;
  readonly gameId: string;
  readonly gameDateTimeUTC: string | null;
  readonly homeTeamId: number;
  readonly awayTeamId: number;
  readonly gameStatus: number | null;
  readonly gameStatusText: string;
  readonly status: ScheduleGameStatus;
};

export type NormalizedSchedule = {
  readonly season: string;
  readonly coverage: {
    readonly startDate: string;
    readonly endDate: string;
  } | null;
  readonly dates: readonly {
    readonly gameDate: string;
    readonly games: readonly ScheduleGame[];
  }[];
};

export type SlateCutoff =
  | { readonly kind: "unknown-coverage" }
  | { readonly kind: "no-scheduled-games" }
  | {
      readonly kind: "scheduled";
      readonly firstTipoffUTC: string;
      readonly locked: boolean;
    };

export type ScheduleSlateRead = {
  readonly gameDate: string;
  readonly coverage: "verified" | "unknown";
  readonly games: readonly ScheduleGame[];
  readonly fantasyGames: readonly ScheduleGame[];
  readonly cutoff: SlateCutoff;
};

export type ScheduleRangeRead = {
  readonly season: string;
  readonly range: {
    readonly startDate: string;
    readonly endDate: string;
  };
  readonly coverage: NormalizedSchedule["coverage"];
  readonly slates: readonly ScheduleSlateRead[];
  readonly teamGamesById: Readonly<Record<string, readonly ScheduleGame[]>>;
};

export const isFantasyScoringGame = (game: ScheduleGame): boolean =>
  game.gameId.startsWith("002") && game.status !== "postponed" && game.status !== "cancelled";

const dateNumber = (date: string): number => {
  const timestamp = Date.parse(`${date}T00:00:00Z`);
  if (!Number.isFinite(timestamp)) return Number.NaN;
  if (new Date(timestamp).toISOString().slice(0, 10) !== date) return Number.NaN;
  return timestamp / 86_400_000;
};

const isCoveredDate = (schedule: NormalizedSchedule, gameDate: string): boolean => {
  const value = dateNumber(gameDate);
  return (
    Number.isFinite(value) &&
    schedule.coverage !== null &&
    gameDate >= schedule.coverage.startDate &&
    gameDate <= schedule.coverage.endDate
  );
};

const gamesOnDate = (schedule: NormalizedSchedule, gameDate: string): readonly ScheduleGame[] =>
  schedule.dates.find((date) => date.gameDate === gameDate)?.games ?? [];

export const evaluateSlate = (
  schedule: NormalizedSchedule,
  gameDate: string,
  now: Date,
): ScheduleSlateRead => {
  if (!isCoveredDate(schedule, gameDate)) {
    return {
      gameDate,
      coverage: "unknown",
      games: [],
      fantasyGames: [],
      cutoff: { kind: "unknown-coverage" },
    };
  }

  const games = gamesOnDate(schedule, gameDate);
  const fantasyGames = games.filter(isFantasyScoringGame);
  const scheduledGames = games.filter(
    (game) => game.status !== "postponed" && game.status !== "cancelled",
  );
  const firstScheduledGame = scheduledGames[0];

  if (!firstScheduledGame?.gameDateTimeUTC) {
    return {
      gameDate,
      coverage: "verified",
      games,
      fantasyGames,
      cutoff: { kind: "no-scheduled-games" },
    };
  }

  return {
    gameDate,
    coverage: "verified",
    games,
    fantasyGames,
    cutoff: {
      kind: "scheduled",
      firstTipoffUTC: firstScheduledGame.gameDateTimeUTC,
      locked: now.getTime() >= Date.parse(firstScheduledGame.gameDateTimeUTC),
    },
  };
};

export const teamGamesOnDate = (
  schedule: NormalizedSchedule,
  gameDate: string,
  teamId: number,
):
  | { readonly coverage: "unknown"; readonly games: readonly [] }
  | { readonly coverage: "verified"; readonly games: readonly ScheduleGame[] } => {
  if (!isCoveredDate(schedule, gameDate)) return { coverage: "unknown", games: [] };
  return {
    coverage: "verified",
    games: gamesOnDate(schedule, gameDate).filter(
      (game) =>
        isFantasyScoringGame(game) && (game.homeTeamId === teamId || game.awayTeamId === teamId),
    ),
  };
};

const datesInRange = (startDate: string, endDate: string): string[] => {
  const start = dateNumber(startDate);
  const end = dateNumber(endDate);
  return Array.from({ length: end - start + 1 }, (_, index) =>
    new Date((start + index) * 86_400_000).toISOString().slice(0, 10),
  );
};

export const readScheduleRange = (
  schedule: NormalizedSchedule,
  range: ScheduleRange,
  now: Date,
): ScheduleRangeRead => {
  const slates = datesInRange(range.startDate, range.endDate).map((gameDate) =>
    evaluateSlate(schedule, gameDate, now),
  );
  const teamGamesById: Record<string, ScheduleGame[]> = {};

  for (const slate of slates) {
    for (const game of slate.fantasyGames) {
      for (const teamId of [game.homeTeamId, game.awayTeamId]) {
        const key = String(teamId);
        teamGamesById[key] ??= [];
        teamGamesById[key].push(game);
      }
    }
  }

  return {
    season: range.season,
    range: {
      startDate: range.startDate,
      endDate: range.endDate,
    },
    coverage: schedule.coverage,
    slates,
    teamGamesById,
  };
};
