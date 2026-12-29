CREATE TABLE `league_roster_players` (
	`league_setup_id` integer DEFAULT 1 NOT NULL,
	`nba_player_id` integer PRIMARY KEY NOT NULL,
	`display_name` text NOT NULL,
	FOREIGN KEY (`league_setup_id`) REFERENCES `league_setup`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "league_roster_players_nba_id" CHECK("league_roster_players"."nba_player_id" > 0),
	CONSTRAINT "league_roster_players_name" CHECK(length(trim("league_roster_players"."display_name")) BETWEEN 1 AND 120)
);
--> statement-breakpoint
CREATE TABLE `league_roster_positions` (
	`nba_player_id` integer NOT NULL,
	`position` text NOT NULL,
	PRIMARY KEY(`nba_player_id`, `position`),
	FOREIGN KEY (`nba_player_id`) REFERENCES `league_roster_players`(`nba_player_id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "league_roster_positions_code" CHECK("league_roster_positions"."position" IN ('PG', 'SG', 'SF', 'PF', 'C'))
);
--> statement-breakpoint
CREATE TABLE `league_scoring_slots` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`league_setup_id` integer DEFAULT 1 NOT NULL,
	`type` text NOT NULL,
	`ordinal` integer NOT NULL,
	FOREIGN KEY (`league_setup_id`) REFERENCES `league_setup`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "league_scoring_slots_type" CHECK("league_scoring_slots"."type" IN ('PG', 'SG', 'G', 'SF', 'PF', 'F', 'C', 'UTIL')),
	CONSTRAINT "league_scoring_slots_ordinal" CHECK("league_scoring_slots"."ordinal" BETWEEN 1 AND 20)
);
--> statement-breakpoint
CREATE UNIQUE INDEX `league_scoring_slots_type_ordinal` ON `league_scoring_slots` (`league_setup_id`,`type`,`ordinal`);--> statement-breakpoint
CREATE TABLE `league_setup` (
	`id` integer PRIMARY KEY NOT NULL,
	`bench_count` integer NOT NULL,
	`injured_list_count` integer NOT NULL,
	`updated_at` integer NOT NULL,
	CONSTRAINT "league_setup_singleton_id" CHECK("league_setup"."id" = 1),
	CONSTRAINT "league_setup_capacity_range" CHECK("league_setup"."bench_count" BETWEEN 0 AND 20 AND "league_setup"."injured_list_count" BETWEEN 0 AND 20)
);
