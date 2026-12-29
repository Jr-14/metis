import {
  type LeagueSetupDraft,
  type LeagueTemplate,
  LeagueTemplateSchema,
  type ScoringSlotType,
  scoringSlotTypes,
  type YahooPosition,
  yahooPositions,
} from "@metis/contracts";
import { asc, eq } from "drizzle-orm";
import { Context, Effect, Layer, Schema } from "effect";
import { Persistence } from "../db/persistence";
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

const readTemplate = Effect.fnUntraced(function* (
  persistence: Persistence["Service"],
): Effect.fn.Return<LeagueTemplate | null, ServiceError> {
  const template = yield* Effect.try({
    try: () => {
      const settings = persistence.db.select().from(leagueSetup).where(eq(leagueSetup.id, 1)).get();
      if (settings === undefined) {
        return null;
      }

      const slots = persistence.db
        .select()
        .from(leagueScoringSlots)
        .orderBy(asc(leagueScoringSlots.type), asc(leagueScoringSlots.ordinal))
        .all();
      const players = persistence.db
        .select()
        .from(leagueRosterPlayers)
        .orderBy(asc(leagueRosterPlayers.nbaPlayerId))
        .all();
      const positions = persistence.db.select().from(leagueRosterPositions).all();
      const positionsByPlayer = new Map<number, Array<YahooPosition>>();
      for (const position of positions) {
        const playerPositions = positionsByPlayer.get(position.nbaPlayerId) ?? [];
        playerPositions.push(position.position);
        positionsByPlayer.set(position.nbaPlayerId, playerPositions);
      }

      return Schema.decodeUnknownSync(LeagueTemplateSchema)({
        scoringSlots: slots
          .map(({ id, type, ordinal }) => ({ id, type, ordinal }))
          .sort((left, right) => {
            const leftType = scoringSlotTypes.indexOf(left.type);
            const rightType = scoringSlotTypes.indexOf(right.type);
            return leftType - rightType || left.ordinal - right.ordinal;
          }),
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
    },
    catch: persistenceFailure,
  }).pipe(
    Effect.tapError((failure) =>
      Effect.logError("League setup database read failed", { error: failure.summary }),
    ),
    Effect.mapError(() => serviceError("The saved league setup could not be read.")),
  );
  return template;
});

const saveTemplate = Effect.fnUntraced(function* (
  persistence: Persistence["Service"],
  draft: LeagueSetupDraft,
  updatedAt: Date,
): Effect.fn.Return<LeagueTemplate, ServiceError> {
  const template = yield* Effect.try({
    try: () =>
      persistence.db.transaction((transaction) => {
        const rosterPlayers = [...draft.rosterPlayers]
          .map((player) => ({
            ...player,
            positions: [...player.positions].sort(
              (left, right) => yahooPositions.indexOf(left) - yahooPositions.indexOf(right),
            ),
          }))
          .sort((left, right) => left.nbaPlayerId - right.nbaPlayerId);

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
          .orderBy(asc(leagueScoringSlots.type), asc(leagueScoringSlots.ordinal))
          .all();
        const scoringSlots: Array<{
          readonly id: number;
          readonly type: ScoringSlotType;
          readonly ordinal: number;
        }> = [];

        for (const type of scoringSlotTypes) {
          const current = existingSlots.filter((slot) => slot.type === type);
          const requestedCount = draft.scoringSlotCounts[type];
          const preserved = current.slice(0, requestedCount);
          scoringSlots.push(...preserved);
          for (const removed of current.slice(requestedCount)) {
            transaction
              .delete(leagueScoringSlots)
              .where(eq(leagueScoringSlots.id, removed.id))
              .run();
          }
          for (let ordinal = current.length + 1; ordinal <= requestedCount; ordinal += 1) {
            const inserted = transaction
              .insert(leagueScoringSlots)
              .values({ type, ordinal })
              .returning({ id: leagueScoringSlots.id })
              .get();
            if (inserted === undefined) {
              throw new Error("A scoring slot was not returned after insertion.");
            }
            scoringSlots.push({ id: inserted.id, type, ordinal });
          }
        }

        transaction.delete(leagueRosterPositions).run();
        transaction.delete(leagueRosterPlayers).run();
        if (rosterPlayers.length > 0) {
          transaction
            .insert(leagueRosterPlayers)
            .values(
              rosterPlayers.map((player) => ({
                nbaPlayerId: player.nbaPlayerId,
                displayName: player.displayName,
              })),
            )
            .run();
          transaction
            .insert(leagueRosterPositions)
            .values(
              rosterPlayers.flatMap((player) =>
                player.positions.map((position: YahooPosition) => ({
                  nbaPlayerId: player.nbaPlayerId,
                  position,
                })),
              ),
            )
            .run();
        }

        return Schema.decodeUnknownSync(LeagueTemplateSchema)({
          scoringSlots: scoringSlots.sort((left, right) => {
            const leftType = scoringSlotTypes.indexOf(left.type);
            const rightType = scoringSlotTypes.indexOf(right.type);
            return leftType - rightType || left.ordinal - right.ordinal;
          }),
          benchCount: draft.benchCount,
          injuredListCount: draft.injuredListCount,
          rosterPlayers,
        });
      }),
    catch: persistenceFailure,
  }).pipe(
    Effect.tapError((failure) =>
      Effect.logError("League setup database save failed", { error: failure.summary }),
    ),
    Effect.mapError(() => serviceError("The league setup could not be saved.")),
  );
  return template;
});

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
