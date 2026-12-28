import assert from "node:assert/strict";
import { test } from "node:test";
import Database from "better-sqlite3";
import { Effect, Schema } from "effect";
import { createApp } from "./app";
import { applyMigrations } from "./db/migrate";
import { appMetadata } from "./db/schema";
import { ValidationError } from "./errors";
import { decodeRequest } from "./http/validation";

test("request validation returns a typed validation error", async () => {
  const decode = decodeRequest(Schema.Struct({ name: Schema.NonEmptyString }));
  await assert.rejects(
    Effect.runPromise(decode({ name: "" })),
    (error: unknown) => error instanceof ValidationError,
  );
});

test("health route runs in process against an isolated SQLite database", async () => {
  const app = createApp(":memory:");
  try {
    const response = await app.request("/api/health");
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { status: "ok", database: "ok" });
  } finally {
    await app.dispose();
  }
});

test("SQLite migrations are safe to apply more than once", () => {
  const database = new Database(":memory:");
  try {
    applyMigrations(database);
    applyMigrations(database);
    const tables = database
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
      .all()
      .map((row) => (row as { name: string }).name);
    assert.deepEqual(tables, ["__drizzle_migrations", "app_metadata"]);
    assert.equal(appMetadata.key.name, "key");
  } finally {
    database.close();
  }
});
