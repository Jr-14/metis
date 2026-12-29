import {
  type LeagueSetupDraft,
  type LeagueTemplate,
  LeagueTemplateSchema,
  scoringSlotTypes,
  type YahooPosition,
  yahooPositions,
} from "@metis/contracts";
import { asc, eq } from "drizzle-orm";
import { Context, Effect, Layer, Schema } from "effect";
import { type AppDatabase, Persistence } from "../db/persistence";
import {
  leagueRosterPlayers,
  leagueRosterPositions,
  leagueScoringSlots,
  leagueSetup,
} from "../db/schema";
import { ServiceError } from "../errors";

export type LeagueSetupServiceShape = {
  readonly read: Effect.Effect<LeagueTemplate | null, ServiceError>;
  readonly save: (
    draft: LeagueSetupDraft,
    updatedAt: Date,
  ) => Effect.Effect<LeagueTemplate, ServiceError>;
};

const serviceError = (message: string) => new ServiceError({ message });
const persistenceFailure = (cause: unknown) => ({
  summary:
    cause instanceof Error && cause.name === "SqliteError"
      ? `${cause.name}: ${cause.message}`
      : cause instanceof Error
        ? cause.name
        : "A non-Error database exception was thrown.",
});

/** Read the complete setup within the caller's transaction. */
export const selectTemplate = (db: Pick<AppDatabase, "select">): LeagueTemplate | null => {
  const settings = db.select().from(leagueSetup).where(eq(leagueSetup.id, 1)).get();
  if (settings === undefined) {
    return null;
  }

  const slots = db
    .select({
      id: leagueScoringSlots.id,
      type: leagueScoringSlots.type,
      ordinal: leagueScoringSlots.ordinal,
    })
    .from(leagueScoringSlots)
    .all();
  const players = db
    .select()
    .from(leagueRosterPlayers)
    .orderBy(asc(leagueRosterPlayers.nbaPlayerId))
    .all();
  const positions = db.select().from(leagueRosterPositions).all();
  const positionsByPlayer = new Map<number, Array<YahooPosition>>();
  for (const { nbaPlayerId, position } of positions) {
    const playerPositions = positionsByPlayer.get(nbaPlayerId) ?? [];
    playerPositions.push(position);
    positionsByPlayer.set(nbaPlayerId, playerPositions);
  }

  return Schema.decodeUnknownSync(LeagueTemplateSchema)({
    scoringSlots: slots.sort(
      (left, right) =>
        scoringSlotTypes.indexOf(left.type) - scoringSlotTypes.indexOf(right.type) ||
        left.ordinal - right.ordinal,
    ),
    benchCount: settings.benchCount,
    injuredListCount: settings.injuredListCount,
    rosterPlayers: players.map(({ nbaPlayerId, displayName }) => ({
      nbaPlayerId,
      displayName,
      positions: (positionsByPlayer.get(nbaPlayerId) ?? []).sort(
        (left, right) => yahooPositions.indexOf(left) - yahooPositions.indexOf(right),
      ),
    })),
  });
};

const readTemplate = (persistence: Persistence["Service"]) =>
  Effect.try({
    try: () => persistence.db.transaction(selectTemplate),
    catch: persistenceFailure,
  }).pipe(
    Effect.tapError((failure) =>
      Effect.logError("League setup database read failed", { error: failure.summary }),
    ),
    Effect.mapError(() => serviceError("The saved league setup could not be read.")),
  );

const saveTemplate = (
  persistence: Persistence["Service"],
  draft: LeagueSetupDraft,
  updatedAt: Date,
) =>
  Effect.try({
    try: () =>
      persistence.db.transaction((transaction) => {
        transaction
          .insert(leagueSetup)
          .values({
            id: 1,
            benchCount: draft.benchCount,
            injuredListCount: draft.injuredListCount,
            updatedAt,
          })
          .onConflictDoUpdate({
            target: leagueSetup.id,
            set: {
              benchCount: draft.benchCount,
              injuredListCount: draft.injuredListCount,
              updatedAt,
            },
          })
          .run();

        const existingSlots = transaction
          .select()
          .from(leagueScoringSlots)
          .orderBy(asc(leagueScoringSlots.ordinal))
          .all();

        for (const type of scoringSlotTypes) {
          const current = existingSlots.filter((slot) => slot.type === type);
          const requestedCount = draft.scoringSlotCounts[type];
          for (const removed of current.slice(requestedCount)) {
            transaction
              .delete(leagueScoringSlots)
              .where(eq(leagueScoringSlots.id, removed.id))
              .run();
          }
          for (let ordinal = current.length + 1; ordinal <= requestedCount; ordinal += 1) {
            transaction.insert(leagueScoringSlots).values({ type, ordinal }).run();
          }
        }

        transaction.delete(leagueRosterPlayers).run();
        if (draft.rosterPlayers.length > 0) {
          transaction
            .insert(leagueRosterPlayers)
            .values(
              draft.rosterPlayers.map(({ nbaPlayerId, displayName }) => ({
                nbaPlayerId,
                displayName,
              })),
            )
            .run();
          transaction
            .insert(leagueRosterPositions)
            .values(
              draft.rosterPlayers.flatMap((player) =>
                player.positions.map((position) => ({
                  nbaPlayerId: player.nbaPlayerId,
                  position,
                })),
              ),
            )
            .run();
        }

        const template = selectTemplate(transaction);
        if (template === null) {
          throw new Error("The league setup was missing after save.");
        }
        return template;
      }),
    catch: persistenceFailure,
  }).pipe(
    Effect.tapError((failure) =>
      Effect.logError("League setup database save failed", { error: failure.summary }),
    ),
    Effect.mapError(() => serviceError("The league setup could not be saved.")),
  );

export class LeagueSetupService extends Context.Service<
  LeagueSetupService,
  LeagueSetupServiceShape
>()("metis/league/LeagueSetupService") {
  static layer = Layer.effect(
    LeagueSetupService,
    Effect.gen(function* () {
      const persistence = yield* Persistence;
      return LeagueSetupService.of({
        read: readTemplate(persistence),
        save: (draft, updatedAt) => saveTemplate(persistence, draft, updatedAt),
      });
    }),
  );
}
