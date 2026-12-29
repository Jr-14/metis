import type { NormalizedSchedule, ScheduleGame, ScheduleGameStatus } from "./domain";
import type { NbaSchedulePayload } from "./schema";

export type ScheduleNormalizationResult =
  | { readonly ok: true; readonly schedule: NormalizedSchedule }
  | { readonly ok: false; readonly reason: string };

type NbaGame = NbaSchedulePayload["leagueSchedule"]["gameDates"][number]["games"][number];

const statusFor = (game: NbaGame): ScheduleGameStatus | null => {
  if (/\b(?:PPD|POSTPONED)\b/i.test(game.gameStatusText)) return "postponed";
  if (/\b(?:CANCELLED|CANCELED|REMOVED)\b/i.test(game.gameStatusText)) return "cancelled";

  switch (game.gameStatus) {
    case 1:
      return "scheduled";
    case 2:
      return "in-progress";
    case 3:
      return "final";
    default:
      return null;
  }
};

const normalizeGame = (game: NbaGame, gameDate: string): ScheduleGame | null => {
  const status = statusFor(game);
  const gameDateTimeUTC = game.gameDateTimeUTC ?? null;
  const removed = status === "postponed" || status === "cancelled";
  if (
    status === null ||
    (!removed && gameDateTimeUTC === null) ||
    game.homeTeam.teamId === game.awayTeam.teamId
  ) {
    return null;
  }

  return {
    gameDate,
    gameId: game.gameId,
    gameDateTimeUTC,
    homeTeamId: game.homeTeam.teamId,
    awayTeamId: game.awayTeam.teamId,
    gameStatus: game.gameStatus ?? null,
    gameStatusText: game.gameStatusText,
    status,
  };
};

export const normalizeNbaSchedule = (
  input: NbaSchedulePayload,
  season: string,
): ScheduleNormalizationResult => {
  const { leagueId, seasonYear } = input.leagueSchedule;
  if (
    (leagueId !== undefined && leagueId !== "00") ||
    (seasonYear !== undefined && seasonYear !== season)
  ) {
    return { ok: false, reason: "NBA schedule identity did not match the request." };
  }

  const seenDates = new Set<string>();
  const seenGameIds = new Set<string>();
  const dates: Array<{ gameDate: string; games: ScheduleGame[] }> = [];

  for (const rawDate of input.leagueSchedule.gameDates) {
    const gameDate = rawDate.gameDate;
    if (seenDates.has(gameDate)) return { ok: false, reason: "Duplicate game date." };
    seenDates.add(gameDate);

    const games: ScheduleGame[] = [];
    for (const rawGame of rawDate.games) {
      const game = normalizeGame(rawGame, gameDate);
      if (!game || seenGameIds.has(game.gameId)) {
        return { ok: false, reason: "Malformed or duplicate game." };
      }
      seenGameIds.add(game.gameId);
      games.push(game);
    }

    games.sort((left, right) => {
      const leftTipoff =
        left.gameDateTimeUTC === null ? Number.POSITIVE_INFINITY : Date.parse(left.gameDateTimeUTC);
      const rightTipoff =
        right.gameDateTimeUTC === null
          ? Number.POSITIVE_INFINITY
          : Date.parse(right.gameDateTimeUTC);
      return leftTipoff - rightTipoff || left.gameId.localeCompare(right.gameId);
    });
    dates.push({ gameDate, games });
  }

  dates.sort((left, right) => left.gameDate.localeCompare(right.gameDate));
  const firstDate = dates[0]?.gameDate;
  const lastDate = dates.at(-1)?.gameDate;

  return {
    ok: true,
    schedule: {
      season,
      coverage:
        firstDate && lastDate
          ? {
              startDate: firstDate,
              endDate: lastDate,
            }
          : null,
      dates,
    },
  };
};
