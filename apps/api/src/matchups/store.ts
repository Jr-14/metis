import { type Matchup, MatchupSchema } from "@metis/contracts";
import { and, asc, eq, sql } from "drizzle-orm";
import { Effect, Schema } from "effect";
import type { AppDatabase } from "../db/persistence";
import { matchupLineupSlots, matchupOpponents, matchups } from "../db/schema";
import {
  LeagueSetupRequired,
  MatchupConflict,
  MatchupNotFound,
  ServiceError,
  ValidationError,
} from "../errors";
import { opponentStarterConflicts } from "./starter-conflicts";

export type MatchupError =
  LeagueSetupRequired | MatchupConflict | MatchupNotFound | ValidationError | ServiceError;
export type Database = Pick<AppDatabase, "select" | "insert" | "delete" | "update">;

export const persist = <A>(operation: string, run: () => A): Effect.Effect<A, MatchupError> =>
  Effect.try({
    try: run,
    catch: (error) =>
      error instanceof MatchupNotFound ||
      error instanceof MatchupConflict ||
      error instanceof ValidationError ||
      error instanceof LeagueSetupRequired
        ? error
        : new ServiceError({ message: `Could not ${operation} the matchup data.` }),
  });

export const readMatchupInputs = (db: Database, id: string): Omit<Matchup, "starterConflicts"> => {
  const row = db.select().from(matchups).where(eq(matchups.id, id)).get();
  if (!row) throw new MatchupNotFound();
  const opponentRoster = db
    .select({
      nbaPlayerId: matchupOpponents.nbaPlayerId,
      displayName: matchupOpponents.displayName,
      positions: matchupOpponents.positions,
    })
    .from(matchupOpponents)
    .where(eq(matchupOpponents.matchupId, id))
    .orderBy(asc(matchupOpponents.ordinal))
    .all();
  return Schema.decodeUnknownSync(MatchupSchema)({
    ...row,
    opponentRoster,
    starterConflicts: [],
  });
};

export const readMatchup = (db: Database, id: string): Matchup => {
  const matchup = readMatchupInputs(db, id);
  const assignments = db
    .select()
    .from(matchupLineupSlots)
    .where(and(eq(matchupLineupSlots.matchupId, id), eq(matchupLineupSlots.side, "opponent")))
    .orderBy(asc(matchupLineupSlots.date), asc(matchupLineupSlots.slotId))
    .all();
  return { ...matchup, starterConflicts: opponentStarterConflicts(matchup, assignments) };
};

export const staleMatchup = () =>
  new MatchupConflict({
    message: "This matchup changed. Reopen the latest version before saving.",
  });

export const advanceRevision = (
  db: Database,
  id: string,
  expectedRevision: number,
  changes: Partial<Pick<Matchup, "actuals">> = {},
) => {
  const updated = db
    .update(matchups)
    .set({ ...changes, revision: sql`${matchups.revision} + 1` })
    .where(and(eq(matchups.id, id), eq(matchups.revision, expectedRevision)))
    .run();
  if (!updated.changes) throw staleMatchup();
};
