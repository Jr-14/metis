import {
  ComparisonRunRequestSchema,
  CreateMatchupSchema,
  LeagueSetupDraftSchema,
  MatchupDaySchema,
  MatchupIdSchema,
  UpdateDaySchema,
  UpdateMatchupSchema,
} from "@metis/contracts";
import { Effect, Layer, ManagedRuntime, Schema } from "effect";
import { Hono } from "hono";
import { ComparisonService } from "./comparisons/service";
import { Persistence } from "./db/persistence";
import { toApiErrorResponse } from "./errors";
import { HealthService } from "./health";
import { decodeRequest } from "./http/validation";
import { LeagueSetupService } from "./league/setup-service";
import { DailyLineupService } from "./matchups/daily-service";
import { MatchupService } from "./matchups/service";
import { NbaHttpClient, type NbaHttpClientOptions } from "./nba/http-client";
import { PlayerStatsAsOfDateSchema } from "./nba/player-game-log";
import { NbaService } from "./nba/service";
import { ScheduleService, type ScheduleServiceDependencies } from "./schedule/service";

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

const matchupOffset = Schema.NumberFromString.check(
  Schema.isInt(),
  Schema.isGreaterThanOrEqualTo(0),
);

const playerSeasonStatsQuery = Schema.Struct({
  season: seasonSchema,
  asOfDate: PlayerStatsAsOfDateSchema,
});

const playerIdSchema = Schema.NumberFromString.pipe(
  Schema.check(
    Schema.isInt({ message: "Player ID must be an integer." }),
    Schema.isGreaterThanOrEqualTo(1, { message: "Player ID must be positive." }),
    Schema.isLessThanOrEqualTo(Number.MAX_SAFE_INTEGER, {
      message: "Player ID must be a safe integer.",
    }),
  ),
);

type ApiRuntimeDependencies = NbaHttpClientOptions & ScheduleServiceDependencies;

export const createApiRuntime = (
  databaseUrl?: string,
  dependencies: ApiRuntimeDependencies = {},
) => {
  const http = NbaHttpClient.layer(dependencies);
  const application = Layer.mergeAll(
    HealthService.layer,
    LeagueSetupService.layer,
    MatchupService.layer,
    DailyLineupService.layer,
  ).pipe(
    Layer.provideMerge(Persistence.layer(databaseUrl)),
    Layer.provideMerge(NbaService.layerFromHttpClient().pipe(Layer.provide(http))),
  );
  const applicationWithSchedule = Layer.mergeAll(
    application,
    ScheduleService.layerFromHttpClient(dependencies).pipe(Layer.provide(http)),
  );
  return ManagedRuntime.make(
    ComparisonService.layer(dependencies).pipe(Layer.provideMerge(applicationWithSchedule)),
  );
};

export const createApp = (databaseUrl?: string, dependencies: ApiRuntimeDependencies = {}) => {
  const runtime = createApiRuntime(databaseUrl, dependencies);
  const app = new Hono();

  app.get("/api/health", async (context) => {
    const health = await runtime.runPromise(HealthService.use((service) => service.check));
    return context.json(health);
  });

  app.get("/api/league-setup", async (context) => {
    const template = await runtime.runPromise(LeagueSetupService.use((service) => service.read));
    context.header("Cache-Control", "no-store");
    return context.json({ template });
  });

  app.put("/api/league-setup", async (context) => {
    const body: unknown = await context.req.json().catch(() => undefined);
    const draft = await runtime.runPromise(decodeRequest(LeagueSetupDraftSchema)(body));
    const template = await runtime.runPromise(
      LeagueSetupService.use((service) => service.save(draft, new Date())),
    );
    return context.json({ template });
  });

  app.use("/api/matchups/*", async (context, next) => {
    context.header("Cache-Control", "no-store");
    await next();
  });

  app.get("/api/matchups", async (context) => {
    const offset = await runtime.runPromise(
      decodeRequest(matchupOffset)(context.req.query("offset") ?? "0"),
    );
    const page = await runtime.runPromise(MatchupService.use((service) => service.list(offset)));
    return context.json(page);
  });

  app.post("/api/matchups", async (context) => {
    const body: unknown = await context.req.json().catch(() => undefined);
    const input = await runtime.runPromise(
      decodeRequest(CreateMatchupSchema, { onExcessProperty: "error" })(body),
    );
    const matchup = await runtime.runPromise(
      MatchupService.use((service) => service.create(input)),
    );
    context.header("Location", `/api/matchups/${matchup.id}`);
    return context.json(matchup, 201);
  });

  app.get("/api/matchups/:id", async (context) => {
    const id = await runtime.runPromise(decodeRequest(MatchupIdSchema)(context.req.param("id")));
    const matchup = await runtime.runPromise(MatchupService.use((service) => service.read(id)));
    return context.json(matchup);
  });

  app.put("/api/matchups/:id", async (context) => {
    const id = await runtime.runPromise(decodeRequest(MatchupIdSchema)(context.req.param("id")));
    const body: unknown = await context.req.json().catch(() => undefined);
    const input = await runtime.runPromise(
      decodeRequest(UpdateMatchupSchema, { onExcessProperty: "error" })(body),
    );
    const matchup = await runtime.runPromise(
      MatchupService.use((service) => service.update(id, input)),
    );
    return context.json(matchup);
  });

  const dayPath = "/api/matchups/:id/days/:date";
  app.get(dayPath, async (context) => {
    const day = await runtime.runPromise(decodeRequest(MatchupDaySchema)(context.req.param()));
    const saved = await runtime.runPromise(DailyLineupService.use((service) => service.read(day)));
    return context.json(saved);
  });

  app.patch(dayPath, async (context) => {
    const day = await runtime.runPromise(decodeRequest(MatchupDaySchema)(context.req.param()));
    const body: unknown = await context.req.json().catch(() => undefined);
    const input = await runtime.runPromise(
      decodeRequest(UpdateDaySchema, { onExcessProperty: "error" })(body),
    );
    const saved = await runtime.runPromise(
      DailyLineupService.use((service) => service.update(day, input)),
      { signal: context.req.raw.signal },
    );
    return context.json(saved);
  });

  app.get(`${dayPath}/teammates/:playerId`, async (context) => {
    const day = await runtime.runPromise(decodeRequest(MatchupDaySchema)(context.req.param()));
    const playerId = await runtime.runPromise(
      decodeRequest(playerIdSchema)(context.req.param("playerId")),
    );
    const team = await runtime.runPromise(
      DailyLineupService.use((service) => service.teammates(day, playerId)),
      { signal: context.req.raw.signal },
    );
    return context.json(team);
  });

  const comparisonsPath = "/api/matchups/:id/comparisons";
  app.post(comparisonsPath, async (context) => {
    const id = await runtime.runPromise(decodeRequest(MatchupIdSchema)(context.req.param("id")));
    const body: unknown = await context.req.json().catch(() => undefined);
    const input = await runtime.runPromise(
      decodeRequest(ComparisonRunRequestSchema, { onExcessProperty: "error" })(body),
    );
    const result = await runtime.runPromise(
      ComparisonService.use((service) => service.run(id, input)),
      { signal: context.req.raw.signal },
    );
    if (result.kind === "no-start-decision") return context.json(result);
    context.header("Location", `${comparisonsPath.replace(":id", id)}/${result.comparison.id}`);
    return context.json(result, result.created ? 201 : 200);
  });

  app.get(comparisonsPath, async (context) => {
    const id = await runtime.runPromise(decodeRequest(MatchupIdSchema)(context.req.param("id")));
    const offset = await runtime.runPromise(
      decodeRequest(matchupOffset)(context.req.query("offset") ?? "0"),
    );
    const page = await runtime.runPromise(
      ComparisonService.use((service) => service.list(id, offset)),
    );
    return context.json(page);
  });

  app.get(`${comparisonsPath}/:comparisonId`, async (context) => {
    const id = await runtime.runPromise(decodeRequest(MatchupIdSchema)(context.req.param("id")));
    const comparisonId = await runtime.runPromise(
      decodeRequest(MatchupIdSchema)(context.req.param("comparisonId")),
    );
    const comparison = await runtime.runPromise(
      ComparisonService.use((service) => service.read(id, comparisonId)),
    );
    return context.json(comparison);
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

  app.get("/api/nba/players/:playerId/stats", async (context) => {
    const query = await runtime.runPromise(
      decodeRequest(playerSeasonStatsQuery)(context.req.query()),
    );
    const playerId = await runtime.runPromise(
      decodeRequest(playerIdSchema)(context.req.param("playerId")),
    );

    const stats = await runtime.runPromise(
      NbaService.use((service) =>
        service.getPlayerSeasonStats(playerId, query.season, query.asOfDate),
      ),
    );
    return context.json(stats);
  });

  app.get("/api/schedule", async (context) => {
    const schedule = await runtime.runPromise(
      ScheduleService.use((service) =>
        service.read({
          season: context.req.query("season"),
          startDate: context.req.query("startDate"),
          endDate: context.req.query("endDate"),
        }),
      ),
    );
    return context.json(schedule);
  });

  app.onError(async (error, context) => {
    const response = toApiErrorResponse(error);
    if (response.status >= 500) {
      await Effect.runPromise(
        Effect.logError("API request failed", {
          method: context.req.method,
          path: context.req.path,
          status: response.status,
          errorType: error instanceof Error ? error.name : typeof error,
        }),
      );
    }
    return context.json(response.body, response.status);
  });

  return Object.assign(app, {
    dispose: () => runtime.dispose(),
  });
};
