import type { Actuals } from "@metis/contracts";
import type { ScheduleRangeRead, ScheduleSlateRead } from "../schedule/domain";

const dayMilliseconds = 86_400_000;

export const previousCalendarDate = (date: string) =>
  new Date(Date.parse(`${date}T00:00:00Z`) - dayMilliseconds).toISOString().slice(0, 10);

export const actualsProblem = (
  actuals: Actuals | null,
  decisionDate: string,
): string | undefined => {
  const requiredDate = previousCalendarDate(decisionDate);
  if (!actuals) {
    return `Save matchup totals through ${requiredDate} before running this comparison.`;
  }
  if (actuals.throughDate < requiredDate) {
    return `Matchup totals are stale. Update them through ${requiredDate} before running this comparison.`;
  }
  if (actuals.throughDate > requiredDate) {
    return `Matchup totals must be frozen through ${requiredDate}, the day before this decision.`;
  }
};

export type SlateAdmission =
  | { readonly kind: "ready"; readonly slate: ScheduleSlateRead; readonly firstTipoffUTC: string }
  | { readonly kind: "empty"; readonly slate: ScheduleSlateRead }
  | { readonly kind: "unavailable" }
  | { readonly kind: "late"; readonly slate: ScheduleSlateRead };

export const admitSlate = (
  schedule: ScheduleRangeRead,
  date: string,
  now: Date,
): SlateAdmission => {
  const slate = schedule.slates.find((candidate) => candidate.gameDate === date);
  if (slate?.coverage !== "verified") return { kind: "unavailable" };
  if (!Number.isFinite(now.getTime())) return { kind: "unavailable" };
  if (slate.fantasyGames.length === 0) return { kind: "empty", slate };
  if (slate.cutoff.kind === "unknown-coverage") return { kind: "unavailable" };
  if (slate.cutoff.kind === "no-scheduled-games") return { kind: "unavailable" };
  const firstTipoff = Date.parse(slate.cutoff.firstTipoffUTC);
  if (slate.cutoff.locked || !Number.isFinite(firstTipoff) || now.getTime() >= firstTipoff) {
    return { kind: "late", slate };
  }
  return { kind: "ready", slate, firstTipoffUTC: slate.cutoff.firstTipoffUTC };
};

export const scheduleRangeIsVerified = (schedule: ScheduleRangeRead) =>
  schedule.slates.every((slate) => slate.coverage === "verified");

export const observeScheduledTipoffs = (
  previous: ReadonlyMap<string, string>,
  slate: ScheduleSlateRead,
) => {
  const observed = new Map<string, string>();
  for (const game of slate.games) {
    if (
      game.status === "postponed" ||
      game.status === "cancelled" ||
      game.gameDateTimeUTC === null
    ) {
      continue;
    }
    const currentTime = Date.parse(game.gameDateTimeUTC);
    const priorTime = previous.get(game.gameId);
    const earliestTime =
      priorTime === undefined ? currentTime : Math.min(currentTime, Date.parse(priorTime));
    observed.set(game.gameId, new Date(earliestTime).toISOString());
  }
  return observed;
};

export const earliestObservedTipoff = (tipoffs: ReadonlyMap<string, string>) =>
  [...tipoffs.values()].sort((left, right) => Date.parse(left) - Date.parse(right))[0];

const projectionGames = (schedule: ScheduleRangeRead) =>
  schedule.slates.map((slate) => ({
    gameDate: slate.gameDate,
    games: slate.fantasyGames.map(({ gameDate, gameId, homeTeamId, awayTeamId }) => ({
      gameDate,
      gameId,
      homeTeamId,
      awayTeamId,
    })),
  }));

/** Tipoff/status changes affect admission; these fields affect projected player-games. */
export const sameProjectionSchedule = (left: ScheduleRangeRead, right: ScheduleRangeRead) =>
  JSON.stringify(projectionGames(left)) === JSON.stringify(projectionGames(right));
