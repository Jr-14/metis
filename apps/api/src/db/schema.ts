import type {
  Actuals,
  AvailabilityStatus,
  ComparisonResult,
  ComparisonSnapshot,
  LeagueTemplate,
  ScoringSlotType,
  YahooPosition,
} from "@metis/contracts";
import { sql } from "drizzle-orm";
import {
  check,
  foreignKey,
  index,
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

export const matchups = sqliteTable(
  "matchups",
  {
    id: text("id").primaryKey(),
    revision: integer("revision").notNull().default(1),
    startDate: text("start_date").notNull(),
    endDate: text("end_date").notNull(),
    // The whole template, including repeated slot IDs, belongs to this matchup from now on.
    template: text("template", { mode: "json" }).$type<LeagueTemplate>().notNull(),
    actuals: text("actuals", { mode: "json" }).$type<Actuals>(),
  },
  (table) => [
    index("matchups_start_id").on(table.startDate, table.id),
    check("matchups_revision", sql`${table.revision} > 0`),
    check(
      "matchups_dates",
      sql`date(${table.startDate}) IS ${table.startDate} AND date(${table.endDate}) IS ${table.endDate} AND ${table.startDate} <= ${table.endDate}`,
    ),
    check("matchups_template", sql`json_type(${table.template}) = 'object'`),
    check(
      "matchups_actuals",
      sql`${table.actuals} IS NULL OR (
        json_type(${table.actuals}, '$.user') IS 'object'
        AND json_type(${table.actuals}, '$.opponent') IS 'object'
        AND json_type(${table.actuals}, '$.throughDate') IS 'text'
        AND json_extract(${table.actuals}, '$.throughDate') BETWEEN date(${table.startDate}, '-1 day') AND ${table.endDate}
      )`,
    ),
  ],
);

export const matchupOpponents = sqliteTable(
  "matchup_opponents",
  {
    matchupId: text("matchup_id")
      .notNull()
      .references(() => matchups.id, { onDelete: "cascade" }),
    nbaPlayerId: integer("nba_player_id").notNull(),
    ordinal: integer("ordinal").notNull(),
    displayName: text("display_name").notNull(),
    positions: text("positions", { mode: "json" }).$type<readonly YahooPosition[]>().notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.matchupId, table.nbaPlayerId] }),
    uniqueIndex("matchup_opponents_order").on(table.matchupId, table.ordinal),
    check("matchup_opponents_player", sql`${table.nbaPlayerId} > 0`),
    check(
      "matchup_opponents_positions",
      sql`json_array_length(${table.positions}) BETWEEN 1 AND 5`,
    ),
  ],
);

// Assignments must survive roster corrections so a removed starter remains visible.
// An absent row is unset; a row without a player holds the slot explicitly empty.
export const matchupLineupSlots = sqliteTable(
  "matchup_lineup_slots",
  {
    matchupId: text("matchup_id")
      .notNull()
      .references(() => matchups.id, { onDelete: "cascade" }),
    side: text("side", { enum: ["user", "opponent"] }).notNull(),
    date: text("date").notNull(),
    slotId: integer("slot_id").notNull(),
    nbaPlayerId: integer("nba_player_id"),
  },
  (table) => [
    primaryKey({ columns: [table.matchupId, table.side, table.date, table.slotId] }),
    uniqueIndex("matchup_lineup_player").on(
      table.matchupId,
      table.side,
      table.date,
      table.nbaPlayerId,
    ),
    check("matchup_lineup_side", sql`${table.side} IN ('user', 'opponent')`),
    check("matchup_lineup_player_id", sql`${table.nbaPlayerId} > 0`),
  ],
);

export const matchupAvailability = sqliteTable(
  "matchup_availability",
  {
    matchupId: text("matchup_id")
      .notNull()
      .references(() => matchups.id, { onDelete: "cascade" }),
    date: text("date").notNull(),
    nbaPlayerId: integer("nba_player_id").notNull(),
    status: text("status").$type<AvailabilityStatus>().notNull(),
    // Retain the confirmed name and NBA team for offline display and later edits.
    displayName: text("display_name").notNull(),
    teamId: integer("team_id"),
  },
  (table) => [
    primaryKey({ columns: [table.matchupId, table.date, table.nbaPlayerId] }),
    check("matchup_availability_date", sql`date(${table.date}) IS ${table.date}`),
    check("matchup_availability_player", sql`${table.nbaPlayerId} > 0`),
    check(
      "matchup_availability_status",
      sql`${table.status} IN ('expected', 'out', 'questionable')`,
    ),
    check("matchup_availability_name", sql`length(trim(${table.displayName})) > 0`),
    check("matchup_availability_team", sql`${table.teamId} > 0`),
  ],
);

export const matchupComparisons = sqliteTable(
  "matchup_comparisons",
  {
    id: text("id").primaryKey(),
    matchupId: text("matchup_id")
      .notNull()
      .references(() => matchups.id, { onDelete: "cascade" }),
    requestKey: text("request_key").notNull(),
    requestFingerprint: text("request_fingerprint").notNull(),
    matchupRevision: integer("matchup_revision").notNull(),
    decisionDate: text("decision_date").notNull(),
    slotId: integer("slot_id").notNull(),
    candidateIds: text("candidate_ids", { mode: "json" }).$type<readonly number[]>().notNull(),
    snapshot: text("snapshot", { mode: "json" }).$type<ComparisonSnapshot>().notNull(),
    result: text("result", { mode: "json" }).$type<ComparisonResult>().notNull(),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
  },
  (table) => [
    uniqueIndex("matchup_comparisons_request_key").on(table.matchupId, table.requestKey),
    index("matchup_comparisons_order").on(table.matchupId, table.createdAt, table.id),
    check("matchup_comparisons_revision", sql`${table.matchupRevision} > 0`),
    check(
      "matchup_comparisons_decision_date",
      sql`date(${table.decisionDate}) IS ${table.decisionDate}`,
    ),
    check("matchup_comparisons_slot", sql`${table.slotId} > 0`),
    check(
      "matchup_comparisons_candidates",
      sql`json_array_length(${table.candidateIds}) BETWEEN 2 AND 3`,
    ),
    check("matchup_comparisons_snapshot", sql`json_type(${table.snapshot}) IS 'object'`),
    check("matchup_comparisons_result", sql`json_type(${table.result}) IS 'object'`),
  ],
);
