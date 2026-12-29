import {
  type CreateMatchup,
  type Matchup,
  type MatchupList,
  MatchupListSchema,
  matchupDateProblem,
  matchupPageSize,
  type UpdateMatchup,
} from "@metis/contracts";
import { desc, eq, sql } from "drizzle-orm";
import { Context, Effect, Layer, Schema } from "effect";
import { Persistence } from "../db/persistence";
import { matchupOpponents, matchups } from "../db/schema";
import { LeagueSetupRequired, MatchupConflict, MatchupNotFound, ValidationError } from "../errors";
import { selectTemplate } from "../league/setup-service";
import { advanceRevision, type Database, type MatchupError, persist, readMatchup } from "./store";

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
  advanceRevision(db, id, expectedRevision, { actuals });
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
