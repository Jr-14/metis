import { mkdtempSync, rmdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import Database from "better-sqlite3";
import { Effect, Schema } from "effect";
import { createApp } from "./app";
import { applyMigrations, migrateDatabase } from "./db/migrate";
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

  it("reports the database ready after migrations have run", async () => {
    const directory = mkdtempSync(join(tmpdir(), "metis-readiness-"));
    const databasePath = join(directory, "metis.sqlite");
    const app = createApp(databasePath);
    try {
      const unready = await app.request("/api/health");
      assert.strictEqual(unready.status, 500);
      assert.deepStrictEqual(await unready.json(), {
        error: { code: "SERVICE_ERROR", message: "Database health check failed." },
      });

      migrateDatabase(databasePath);
      const response = await app.request("/api/health");
      assert.strictEqual(response.status, 200);
      assert.deepStrictEqual(await response.json(), { status: "ok", database: "ok" });
    } finally {
      await app.dispose();
      rmSync(directory, { recursive: true });
    }
  });

  it("returns the JSON error response when the app runtime cannot open the database", async () => {
    const directory = mkdtempSync(join(tmpdir(), "metis-unopenable-"));
    const app = createApp(directory);
    try {
      const response = await app.request("/api/league-setup");
      assert.strictEqual(response.status, 500);
      assert.deepStrictEqual(await response.json(), {
        error: { code: "SERVICE_ERROR", message: "An unexpected service error occurred." },
      });
    } finally {
      await app.dispose();
      rmdirSync(directory);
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
        "matchup_availability",
        "matchup_comparisons",
        "matchup_lineup_slots",
        "matchup_opponents",
        "matchups",
        "sqlite_sequence",
      ]);
      assert.strictEqual(appMetadata.key.name, "key");
    } finally {
      database.close();
    }
  });
});
