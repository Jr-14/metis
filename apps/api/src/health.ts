import { sql } from "drizzle-orm";
import { Context, Effect, Layer } from "effect";
import { Persistence } from "./db/persistence";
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
          persistence.db.run(sql`SELECT 1`);
          return { status: "ok", database: "ok" } as const;
        },
        catch: () => new ServiceError({ message: "Database health check failed." }),
      });

      return HealthService.of({ check });
    }),
  );
}
