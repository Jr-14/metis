import {
  type DailyLineup,
  type MatchupDay,
  nbaSeason,
  type TeammatesSchema,
  type UpdateDay,
} from "@metis/contracts";
import { Context, Effect, Layer, Result } from "effect";
import { Persistence } from "../db/persistence";
import { type NbaDataError, NbaFetchError, ValidationError } from "../errors";
import { NbaService, type NbaServiceShape } from "../nba/service";
import {
  lineupProblem,
  matchupPlayers,
  planOverrides,
  relevantTeams,
  teammatesOnTeam,
} from "./daily-rules";
import { readDay, writeDay } from "./daily-store";
import { type MatchupError, persist, staleMatchup } from "./store";

type LookupError = NbaFetchError | NbaDataError;
const lookupBudget = Effect.timeoutOrElse({
  duration: "18 seconds",
  orElse: () =>
    Effect.fail(
      new NbaFetchError({
        endpoint: "teammates",
        message: "NBA teammate lookup timed out. Try again.",
      }),
    ),
});

const teammates = Effect.fnUntraced(function* (
  nba: NbaServiceShape,
  { matchup, date }: DailyLineup,
  playerId: number,
) {
  if (!matchupPlayers(matchup).has(playerId)) {
    return yield* new ValidationError({ message: "Select a player from either matchup roster." });
  }
  const season = nbaSeason(date);
  const directory = yield* nba.getPlayerDirectory(season);
  const anchor = directory.find(({ personId }) => personId === playerId);
  if (!anchor?.teamId) return { teamId: null, teamAbbreviation: null, players: [] };
  const { teamId, teamAbbreviation } = anchor;
  const roster = yield* nba.getTeamRoster(teamId, season);
  return { teamId, teamAbbreviation, players: teammatesOnTeam(matchup, directory, teamId, roster) };
});

const confirmOverrides = Effect.fnUntraced(function* (
  nba: NbaServiceShape,
  saved: DailyLineup,
  edits: UpdateDay["availability"],
) {
  const plan = planOverrides(saved, edits);
  if (Result.isFailure(plan)) return yield* new ValidationError({ message: plan.failure });
  const { confirmed, teamIds } = plan.success;
  if (!teamIds.size) return confirmed;

  const { matchup, date } = saved;
  const season = nbaSeason(date);
  const directory = yield* nba.getPlayerDirectory(season);
  const relevant = relevantTeams(matchup, directory);
  for (const id of teamIds) {
    if (!relevant.has(id)) {
      return yield* new ValidationError({ message: "This NBA team has no matchup players." });
    }
  }
  const teams = yield* Effect.forEach(
    teamIds,
    (teamId) =>
      nba.getTeamRoster(teamId, season).pipe(
        Effect.map((roster) => ({
          teamId,
          members: teammatesOnTeam(matchup, directory, teamId, roster),
        })),
      ),
    { concurrency: 4 },
  );
  for (const { nbaPlayerId, status, teamId } of edits) {
    if (teamId === undefined || status === null) continue;
    const member = teams
      .find((team) => team.teamId === teamId)
      ?.members.find((player) => player.nbaPlayerId === nbaPlayerId);
    if (!member) {
      return yield* new ValidationError({
        message: `NBA ID ${nbaPlayerId} is not a teammate on that team. Check the roster again.`,
      });
    }
    confirmed.push({ ...member, status, teamId });
  }
  return confirmed;
});

export class DailyLineupService extends Context.Service<
  DailyLineupService,
  {
    readonly read: (day: MatchupDay) => Effect.Effect<DailyLineup, MatchupError>;
    readonly update: (
      day: MatchupDay,
      edits: UpdateDay,
    ) => Effect.Effect<DailyLineup, MatchupError | LookupError>;
    readonly teammates: (
      day: MatchupDay,
      playerId: number,
    ) => Effect.Effect<typeof TeammatesSchema.Type, MatchupError | LookupError>;
  }
>()("metis/matchups/DailyLineupService") {
  static readonly layer = Layer.effect(
    DailyLineupService,
    Effect.gen(function* () {
      const { db } = yield* Persistence;
      const nba = yield* NbaService;
      const read = (day: MatchupDay) =>
        persist("read", () => db.transaction((tx) => readDay(tx, day)));
      return DailyLineupService.of({
        read,
        teammates: (day, playerId) =>
          read(day).pipe(
            Effect.flatMap((saved) => teammates(nba, saved, playerId)),
            lookupBudget,
          ),
        update: Effect.fnUntraced(function* (day, edits) {
          const saved = yield* read(day);
          if (saved.matchup.revision !== edits.expectedRevision) return yield* staleMatchup();
          const problem = lineupProblem(saved, edits.slots);
          if (problem) return yield* new ValidationError({ message: problem });
          const overrides = yield* confirmOverrides(nba, saved, edits.availability).pipe(
            lookupBudget,
          );
          // The conditional revision update protects the inputs checked before NBA lookups.
          return yield* persist("save", () =>
            db.transaction((tx) => writeDay(tx, day, edits, overrides), { behavior: "immediate" }),
          );
        }),
      });
    }),
  );
}
