import { serve } from "@hono/node-server";
import { createApp } from "./app";

const port = Number(process.env.PORT ?? 3000);
const app = createApp();
const server = serve({ fetch: app.fetch, port }, (info) => {
  console.info(`Metis API listening on http://localhost:${info.port}`);
});

const shutdown = () => {
  server.close(() => {
    void app.dispose();
  });
};

process.once("SIGINT", shutdown);
process.once("SIGTERM", shutdown);
