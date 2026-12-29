import {
  type CreateMatchup,
  type Matchup,
  type MatchupList,
  MatchupListSchema,
  MatchupSchema,
  matchupDateProblem,
  matchupPageSize,
  type UpdateMatchup,
} from "@metis/contracts";
import { and, asc, desc, eq, sql } from "drizzle-orm";
import { Context, Effect, Layer, Schema } from "effect";
import { type AppDatabase, Persistence } from "../db/persistence";
import { matchupLineupSlots, matchupOpponents, matchups } from "../db/schema";
import {
  LeagueSetupRequired,
  MatchupConflict,
  MatchupNotFound,
  ServiceError,
  ValidationError,
} from "../errors";
import { selectTemplate } from "../league/setup-service";
import { opponentStarterConflicts } from "./starter-conflicts";

type MatchupError =
  LeagueSetupRequired | MatchupConflict | MatchupNotFound | ValidationError | ServiceError;
type Database = Pick<AppDatabase, "select" | "insert" | "delete" | "update">;

const persist = <A>(operation: string, run: () => A): Effect.Effect<A, MatchupError> =>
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

const readMatchup = (db: Database, id: string): Matchup => {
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
  const assignments = db
    .select()
    .from(matchupLineupSlots)
    .where(and(eq(matchupLineupSlots.matchupId, id), eq(matchupLineupSlots.side, "opponent")))
    .orderBy(asc(matchupLineupSlots.date), asc(matchupLineupSlots.slotId))
    .all();
  const matchup = Schema.decodeUnknownSync(MatchupSchema)({
    ...row,
    opponentRoster,
    starterConflicts: [],
  });
  return { ...matchup, starterConflicts: opponentStarterConflicts(matchup, assignments) };
};

const insertOpponents = (db: Database, matchupId: string, players: Matchup["opponentRoster"]) => {
  if (players.length === 0) return;
  db.insert(matchupOpponents)
    .values(players.map((player, ordinal) => ({ ...player, matchupId, ordinal })))
    .run();
};

const listMatchups = (db: Database, offset: number) => {
  const rows = db
    .select({
      id: matchups.id,
      revision: matchups.revision,
      startDate: matchups.startDate,
      endDate: matchups.endDate,
      totalsThrough: sql<string | null>`json_extract(${matchups.actuals}, '$.throughDate')`,
    })
    .from(matchups)
    .orderBy(desc(matchups.startDate), desc(matchups.id))
    .offset(offset)
    .limit(matchupPageSize + 1)
    .all();
  return Schema.decodeUnknownSync(MatchupListSchema)({
    matchups: rows.slice(0, matchupPageSize),
    hasMore: rows.length > matchupPageSize,
  });
};

const createMatchup = (
  db: Database,
  { id, startDate, endDate, actuals, opponentRoster }: CreateMatchup,
) => {
  const template = selectTemplate(db);
  if (!template) throw new LeagueSetupRequired();
  const inserted = db
    .insert(matchups)
    .values({ id, startDate, endDate, template, actuals })
    .onConflictDoNothing({ target: matchups.id })
    .run();
  if (!inserted.changes) throw new MatchupConflict({ message: "This matchup already exists." });
  insertOpponents(db, id, opponentRoster);
  return readMatchup(db, id);
};

const updateMatchup = (
  db: Database,
  id: string,
  { expectedRevision, opponentRoster, actuals }: UpdateMatchup,
) => {
  const dates = db
    .select({ startDate: matchups.startDate, endDate: matchups.endDate })
    .from(matchups)
    .where(eq(matchups.id, id))
    .get();
  if (!dates) throw new MatchupNotFound();
  const problem = matchupDateProblem({ ...dates, actuals });
  if (problem) throw new ValidationError({ message: problem });
  const updated = db
    .update(matchups)
    .set({ actuals, revision: sql`${matchups.revision} + 1` })
    .where(and(eq(matchups.id, id), eq(matchups.revision, expectedRevision)))
    .run();
  if (!updated.changes) {
    throw new MatchupConflict({
      message: "This matchup changed. Reopen the latest version before saving.",
    });
  }
  db.delete(matchupOpponents).where(eq(matchupOpponents.matchupId, id)).run();
  insertOpponents(db, id, opponentRoster);
  return readMatchup(db, id);
};

export class MatchupService extends Context.Service<
  MatchupService,
  {
    readonly list: (offset: number) => Effect.Effect<MatchupList, MatchupError>;
    readonly read: (id: string) => Effect.Effect<Matchup, MatchupError>;
    readonly create: (input: CreateMatchup) => Effect.Effect<Matchup, MatchupError>;
    readonly update: (id: string, input: UpdateMatchup) => Effect.Effect<Matchup, MatchupError>;
  }
>()("metis/matchups/MatchupService") {
  static readonly layer = Layer.effect(
    MatchupService,
    Effect.gen(function* () {
      const { db } = yield* Persistence;
      return MatchupService.of({
        list: (offset) => persist("list", () => listMatchups(db, offset)),
        read: (id) => persist("read", () => db.transaction((tx) => readMatchup(tx, id))),
        create: (input) =>
          persist("create", () =>
            db.transaction((tx) => createMatchup(tx, input), { behavior: "immediate" }),
          ),
        update: (id, input) =>
          persist("update", () =>
            db.transaction((tx) => updateMatchup(tx, id, input), { behavior: "immediate" }),
          ),
      });
    }),
  );
}
