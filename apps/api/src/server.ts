import { serve } from "@hono/node-server";
import { createApp } from "./app";

const port = Number(process.env.PORT ?? 3000);
const hostname = process.env.HOST ?? "127.0.0.1";
const app = createApp();
const server = serve({ fetch: app.fetch, hostname, port }, (info) => {
  console.info(`Metis API listening on ${hostname}:${info.port}`);
});

const shutdown = () => {
  server.close(() => {
    void app.dispose();
  });
};

process.once("SIGINT", shutdown);
process.once("SIGTERM", shutdown);
