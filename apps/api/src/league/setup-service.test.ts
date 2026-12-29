import { assert, it } from "@effect/vitest";
import { Effect, Exit, Layer, Logger } from "effect";
import { Persistence } from "../db/persistence";
import { LeagueSetupService } from "./setup-service";

it.effect("logs safe diagnostics when the league setup tables are missing", () => {
  const messages: Array<string> = [];
  const logger = Logger.make(({ message }) => {
    messages.push(JSON.stringify(message));
  });
  const layer = Layer.merge(
    LeagueSetupService.layer.pipe(Layer.provide(Persistence.layer(":memory:"))),
    Logger.layer([logger]),
  );

  return Effect.gen(function* () {
    const exit = yield* Effect.exit(
      LeagueSetupService.use((service) => service.read).pipe(Effect.provide(layer)),
    );

    assert.isTrue(Exit.isFailure(exit));
    assert.isTrue(
      messages.some((message) => message.includes("League setup database read failed")),
    );
    assert.isTrue(messages.some((message) => message.includes("no such table: league_setup")));
  });
});
