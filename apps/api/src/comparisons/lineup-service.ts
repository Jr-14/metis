import { type LineupSide, type MatchupDay, nbaSeason } from "@metis/contracts";
import { Data, DateTime, Effect, Result } from "effect";
import { MatchupConflict, ScheduleUnavailableError, ValidationError } from "../errors";
import { lineupProblem } from "../matchups/daily-rules";
import { DailyLineupService } from "../matchups/daily-service";
import { NbaService } from "../nba/service";
import { ScheduleService } from "../schedule/service";
import { decisionProblem, type SlotDecision } from "./candidates";
import { seasonScores } from "./lineup-scoring";
import { prepareLineups, projectLineups } from "./lineups";
import type { ComparisonInput } from "./simulation";

export type LineupRequest = MatchupDay & SlotDecision & { readonly expectedRevision: number };

export class LineupDataGap extends Data.TaggedError("LineupDataGap")<{
  readonly reason: "team" | "history";
  readonly playerId: number;
  readonly side: LineupSide;
  readonly gameDate: string;
}> {
  override get message() {
    const missing = this.reason === "team" ? "a confirmed NBA team" : "current-season history";
    return `NBA ID ${this.playerId} needs ${missing} for the ${this.side} lineup on ${this.gameDate}.`;
  }
}

/** Collect the shared evidence once. Admission, actual totals and evaluation belong to the caller. */
export const planLineups = Effect.fnUntraced(function* (request: LineupRequest) {
  const { id, date, expectedRevision } = request;
  const lineups = yield* DailyLineupService;
  const readDay = Effect.fnUntraced(function* (date: string) {
    const lineup = yield* lineups.read({ id, date });
    if (lineup.matchup.revision !== expectedRevision) {
      return yield* new MatchupConflict({ message: "The matchup changed. Reload the lineups." });
    }
    const problem = lineupProblem(lineup, lineup.slots);
    if (problem) return yield* new ValidationError({ message: `${date}: ${problem}` });
    return lineup;
  });
  const first = yield* readDay(date);
  const problem = decisionProblem(first, request);
  if (problem) return yield* new ValidationError({ message: problem });

  const season = nbaSeason(date);
  const schedule = yield* ScheduleService;
  const { slates } = yield* schedule.read({
    season,
    startDate: date,
    endDate: first.matchup.endDate,
  });
  const days = [];
  for (const slate of slates) {
    if (slate.coverage !== "verified") {
      return yield* new ScheduleUnavailableError({
        message: `Cannot verify the NBA schedule for ${slate.gameDate}.`,
      });
    }
    const lineup = slate.gameDate === date ? first : yield* readDay(slate.gameDate);
    days.push({ lineup, games: slate.fantasyGames });
  }

  const nba = yield* NbaService;
  const directory = yield* nba.getPlayerDirectory(season);
  const teams = new Map<number, number | null>();
  for (const { personId, teamId } of directory) {
    const conflicting = teams.has(personId) && teams.get(personId) !== teamId;
    teams.set(personId, conflicting ? null : teamId);
  }
  const prepared = prepareLineups(request, days, teams);
  if (Result.isFailure(prepared)) {
    return yield* new LineupDataGap({ ...prepared.failure, reason: "team" });
  }

  const asOf = DateTime.formatIsoDateUtc(
    DateTime.subtract(DateTime.makeUnsafe(`${date}T00:00:00Z`), { days: 1 }),
  );
  const stats = yield* Effect.forEach(
    prepared.success.historyIds,
    (playerId) => nba.getPlayerSeasonStats(playerId, season, asOf),
    { concurrency: 4 },
  );
  const histories = [];
  for (const player of stats) {
    if (player.kind === "available") {
      histories.push(player);
    } else {
      const need = prepared.success.required.get(player.playerId);
      if (need) return yield* new LineupDataGap({ ...need, reason: "history" });
    }
  }
  return {
    ...projectLineups(prepared.success, seasonScores(histories)),
    histories,
  } satisfies Omit<ComparisonInput, "actuals">;
});
