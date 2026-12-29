import { assert, describe, it } from "@effect/vitest";
import Database from "better-sqlite3";
import { Effect, Schema } from "effect";
import { createApp } from "./app";
import { applyMigrations } from "./db/migrate";
import { appMetadata } from "./db/schema";
import { ValidationError } from "./errors";
import { decodeRequest } from "./http/validation";

describe("API app", () => {
  it.effect("request validation returns a typed validation error", () => {
    const decode = decodeRequest(Schema.Struct({ name: Schema.NonEmptyString }));
    return Effect.gen(function* () {
      const error = yield* Effect.flip(decode({ name: "" }));
      assert.strictEqual(error._tag, "ValidationError");
      assert.instanceOf(error, ValidationError);
    });
  });

  it("health route runs in process against an isolated SQLite database", async () => {
    const app = createApp(":memory:");
    try {
      const response = await app.request("/api/health");
      assert.strictEqual(response.status, 200);
      assert.deepStrictEqual(await response.json(), { status: "ok", database: "ok" });
    } finally {
      await app.dispose();
    }
  });

  it("SQLite migrations are safe to apply more than once", () => {
    const database = new Database(":memory:");
    try {
      applyMigrations(database);
      applyMigrations(database);
      const tables = database
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
        .pluck()
        .all();
      assert.deepStrictEqual(tables, [
        "__drizzle_migrations",
        "app_metadata",
        "league_roster_players",
        "league_roster_positions",
        "league_scoring_slots",
        "league_setup",
        "sqlite_sequence",
      ]);
      assert.strictEqual(appMetadata.key.name, "key");
    } finally {
      database.close();
    }
  });
});
