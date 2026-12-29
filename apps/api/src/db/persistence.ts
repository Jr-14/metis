import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import Database from "better-sqlite3";
import { type BetterSQLite3Database, drizzle } from "drizzle-orm/better-sqlite3";
import { Context, Effect, Layer, Schema } from "effect";
import * as schema from "./schema";

export type AppDatabase = BetterSQLite3Database<typeof schema>;

export class PersistenceError extends Schema.TaggedError<PersistenceError>()("PersistenceError", {
  message: Schema.String,
}) {}

export class Persistence extends Context.Service<
  Persistence,
  {
    readonly client: Database.Database;
    readonly db: AppDatabase;
  }
>()("metis/db/Persistence") {
  static layer(databaseUrl: string | undefined = process.env.DATABASE_URL) {
    return Layer.effect(
      Persistence,
      Effect.gen(function* () {
        const client = yield* Effect.acquireRelease(
          Effect.try({
            try: () => openDatabase(databaseUrl),
            catch: () => new PersistenceError({ message: "Could not open the SQLite database." }),
          }),
          (database) => Effect.sync(() => database.close()),
        );

        return Persistence.of({
          client,
          db: drizzle(client, { schema }),
        });
      }),
    );
  }
}

export const openDatabase = (databaseUrl: string | undefined = process.env.DATABASE_URL) => {
  const configuredPath = databaseUrl ?? "./data/metis.sqlite";
  if (configuredPath === ":memory:") {
    const database = new Database(configuredPath);
    database.pragma("foreign_keys = ON");
    return database;
  }

  const databasePath = resolve(configuredPath);
  mkdirSync(dirname(databasePath), { recursive: true });
  const database = new Database(databasePath);
  database.pragma("foreign_keys = ON");
  return database;
};
