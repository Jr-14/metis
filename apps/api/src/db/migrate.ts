import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import { openDatabase } from "./persistence";

const migrationsFolder = fileURLToPath(new URL("../../drizzle", import.meta.url));

export const applyMigrations = (database: ReturnType<typeof openDatabase>) => {
  migrate(drizzle(database), { migrationsFolder });
};

export const migrateDatabase = (databaseUrl?: string) => {
  const database = openDatabase(databaseUrl);
  try {
    applyMigrations(database);
  } finally {
    database.close();
  }
};

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  migrateDatabase();
  console.info("SQLite migrations applied.");
}
