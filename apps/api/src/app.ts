import { Layer, ManagedRuntime, Schema } from "effect";
import { Hono } from "hono";
import { Persistence } from "./db/persistence";
import { toApiErrorResponse } from "./errors";
import { HealthService } from "./health";
import { decodeRequest } from "./http/validation";
import type { NbaHttpClientOptions } from "./nba/http-client";
import { NbaService } from "./nba/service";

const seasonSchema = Schema.String.pipe(
  Schema.check(
    Schema.isPattern(/^\d{4}-\d{2}$/, {
      message: "Season must use the YYYY-YY format.",
    }),
  ),
);

const playerSearchTextSchema = Schema.Trim.pipe(
  Schema.check(
    Schema.isNonEmpty({
      message: "Player search query cannot be empty.",
    }),
  ),
);

const teamIdSchema = Schema.NumberFromString.pipe(
  Schema.check(
    Schema.isInt({ message: "Team ID must be an integer." }),
    Schema.isGreaterThanOrEqualTo(1, { message: "Team ID must be positive." }),
    Schema.isLessThanOrEqualTo(Number.MAX_SAFE_INTEGER, {
      message: "Team ID must be a safe integer.",
    }),
  ),
);

const searchPlayersQuery = Schema.Struct({
  q: playerSearchTextSchema,
  season: seasonSchema,
});

const rosterQuery = Schema.Struct({
  season: seasonSchema,
});

export const createApiRuntime = (databaseUrl?: string, nbaOptions: NbaHttpClientOptions = {}) =>
  ManagedRuntime.make(
    Layer.merge(
      HealthService.layer.pipe(Layer.provide(Persistence.layer(databaseUrl))),
      NbaService.layer(nbaOptions),
    ),
  );

export const createApp = (databaseUrl?: string, nbaOptions: NbaHttpClientOptions = {}) => {
  const runtime = createApiRuntime(databaseUrl, nbaOptions);
  const app = new Hono();

  app.get("/api/health", async (context) => {
    const health = await runtime.runPromise(HealthService.use((service) => service.check));
    return context.json(health);
  });

  app.get("/api/nba/players", async (context) => {
    const query = await runtime.runPromise(decodeRequest(searchPlayersQuery)(context.req.query()));

    const players = await runtime.runPromise(
      NbaService.use((service) => service.searchPlayers(query.season, query.q)),
    );
    return context.json({ season: query.season, query: query.q, players });
  });

  app.get("/api/nba/teams/:teamId/roster", async (context) => {
    const query = await runtime.runPromise(decodeRequest(rosterQuery)(context.req.query()));
    const teamId = await runtime.runPromise(
      decodeRequest(teamIdSchema)(context.req.param("teamId")),
    );

    const players = await runtime.runPromise(
      NbaService.use((service) => service.getTeamRoster(teamId, query.season)),
    );
    return context.json({ season: query.season, teamId, players });
  });

  app.onError((error, context) => {
    const response = toApiErrorResponse(error);
    return context.json(response.body, response.status);
  });

  return Object.assign(app, {
    dispose: () => runtime.dispose(),
  });
};
