import { Layer, ManagedRuntime } from "effect";
import { Hono } from "hono";
import { Persistence } from "./db/persistence";
import { toApiErrorResponse } from "./errors";
import { HealthService } from "./health";

export const createApiRuntime = (databaseUrl?: string) =>
  ManagedRuntime.make(HealthService.layer.pipe(Layer.provide(Persistence.layer(databaseUrl))));

export const createApp = (databaseUrl?: string) => {
  const runtime = createApiRuntime(databaseUrl);
  const app = new Hono();

  app.get("/api/health", async (context) => {
    const health = await runtime.runPromise(HealthService.use((service) => service.check));
    return context.json(health);
  });

  app.onError((error, context) => {
    const response = toApiErrorResponse(error);
    return context.json(response.body, response.status);
  });

  return Object.assign(app, {
    dispose: () => runtime.dispose(),
  });
};
