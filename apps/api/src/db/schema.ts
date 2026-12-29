import type { ScoringSlotType, YahooPosition } from "@metis/contracts";
import { sql } from "drizzle-orm";
import {
  check,
  foreignKey,
  integer,
  primaryKey,
  sqliteTable,
  text,
  uniqueIndex,
} from "drizzle-orm/sqlite-core";

export const appMetadata = sqliteTable("app_metadata", {
  key: text("key").primaryKey(),
  value: text("value").notNull(),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
});

export const leagueSetup = sqliteTable(
  "league_setup",
  {
    id: integer("id").primaryKey(),
    benchCount: integer("bench_count").notNull(),
    injuredListCount: integer("injured_list_count").notNull(),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
  },
  (table) => [
    check("league_setup_singleton_id", sql`${table.id} = 1`),
    check(
      "league_setup_capacity_range",
      sql`${table.benchCount} BETWEEN 0 AND 20 AND ${table.injuredListCount} BETWEEN 0 AND 20`,
    ),
  ],
);

export const leagueScoringSlots = sqliteTable(
  "league_scoring_slots",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    setupId: integer("league_setup_id")
      .notNull()
      .default(1)
      .references(() => leagueSetup.id, { onDelete: "cascade" }),
    type: text("type").$type<ScoringSlotType>().notNull(),
    ordinal: integer("ordinal").notNull(),
  },
  (table) => [
    uniqueIndex("league_scoring_slots_type_ordinal").on(table.setupId, table.type, table.ordinal),
    check(
      "league_scoring_slots_type",
      sql`${table.type} IN ('PG', 'SG', 'G', 'SF', 'PF', 'F', 'C', 'UTIL')`,
    ),
    check("league_scoring_slots_ordinal", sql`${table.ordinal} BETWEEN 1 AND 20`),
  ],
);

export const leagueRosterPlayers = sqliteTable(
  "league_roster_players",
  {
    setupId: integer("league_setup_id")
      .notNull()
      .default(1)
      .references(() => leagueSetup.id, { onDelete: "cascade" }),
    nbaPlayerId: integer("nba_player_id").primaryKey(),
    displayName: text("display_name").notNull(),
  },
  (table) => [
    check("league_roster_players_nba_id", sql`${table.nbaPlayerId} > 0`),
    check("league_roster_players_name", sql`length(trim(${table.displayName})) BETWEEN 1 AND 120`),
  ],
);

export const leagueRosterPositions = sqliteTable(
  "league_roster_positions",
  {
    nbaPlayerId: integer("nba_player_id").notNull(),
    position: text("position").$type<YahooPosition>().notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.nbaPlayerId, table.position] }),
    foreignKey({
      columns: [table.nbaPlayerId],
      foreignColumns: [leagueRosterPlayers.nbaPlayerId],
      name: "league_roster_positions_player_fk",
    }).onDelete("cascade"),
    check("league_roster_positions_code", sql`${table.position} IN ('PG', 'SG', 'SF', 'PF', 'C')`),
  ],
);
