import { Context, Effect, Layer } from "effect";
import { Persistence } from "./db/persistence";
import {
  appMetadata,
  leagueRosterPlayers,
  leagueRosterPositions,
  leagueScoringSlots,
  leagueSetup,
  matchupAvailability,
  matchupLineupSlots,
  matchupOpponents,
  matchups,
} from "./db/schema";
import { ServiceError } from "./errors";

export class HealthService extends Context.Service<
  HealthService,
  {
    readonly check: Effect.Effect<
      {
        readonly status: "ok";
        readonly database: "ok";
      },
      ServiceError
    >;
  }
>()("metis/HealthService") {
  static layer = Layer.effect(
    HealthService,
    Effect.gen(function* () {
      const persistence = yield* Persistence;
      const check = Effect.try({
        try: () => {
          for (const table of [
            appMetadata,
            leagueSetup,
            leagueScoringSlots,
            leagueRosterPlayers,
            leagueRosterPositions,
            matchups,
            matchupOpponents,
            matchupLineupSlots,
            matchupAvailability,
          ]) {
            persistence.db.select().from(table).limit(0).all();
          }
          return { status: "ok", database: "ok" } as const;
        },
        catch: () => new ServiceError({ message: "Database health check failed." }),
      });

      return HealthService.of({ check });
    }),
  );
}
