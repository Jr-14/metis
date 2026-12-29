CREATE TABLE `matchup_lineup_slots` (
	`matchup_id` text NOT NULL,
	`side` text NOT NULL,
	`date` text NOT NULL,
	`slot_id` integer NOT NULL,
	`nba_player_id` integer,
	PRIMARY KEY(`matchup_id`, `side`, `date`, `slot_id`),
	FOREIGN KEY (`matchup_id`) REFERENCES `matchups`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "matchup_lineup_side" CHECK("matchup_lineup_slots"."side" IN ('user', 'opponent')),
	CONSTRAINT "matchup_lineup_player_id" CHECK("matchup_lineup_slots"."nba_player_id" > 0)
);
--> statement-breakpoint
CREATE UNIQUE INDEX `matchup_lineup_player` ON `matchup_lineup_slots` (`matchup_id`,`side`,`date`,`nba_player_id`);--> statement-breakpoint
CREATE TABLE `matchup_opponents` (
	`matchup_id` text NOT NULL,
	`nba_player_id` integer NOT NULL,
	`ordinal` integer NOT NULL,
	`display_name` text NOT NULL,
	`positions` text NOT NULL,
	PRIMARY KEY(`matchup_id`, `nba_player_id`),
	FOREIGN KEY (`matchup_id`) REFERENCES `matchups`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "matchup_opponents_player" CHECK("matchup_opponents"."nba_player_id" > 0),
	CONSTRAINT "matchup_opponents_positions" CHECK(json_array_length("matchup_opponents"."positions") BETWEEN 1 AND 5)
);
--> statement-breakpoint
CREATE UNIQUE INDEX `matchup_opponents_order` ON `matchup_opponents` (`matchup_id`,`ordinal`);--> statement-breakpoint
CREATE TABLE `matchups` (
	`id` text PRIMARY KEY NOT NULL,
	`revision` integer DEFAULT 1 NOT NULL,
	`start_date` text NOT NULL,
	`end_date` text NOT NULL,
	`template` text NOT NULL,
	`actuals` text,
	CONSTRAINT "matchups_revision" CHECK("matchups"."revision" > 0),
	CONSTRAINT "matchups_dates" CHECK(date("matchups"."start_date") IS "matchups"."start_date" AND date("matchups"."end_date") IS "matchups"."end_date" AND "matchups"."start_date" <= "matchups"."end_date"),
	CONSTRAINT "matchups_template" CHECK(json_type("matchups"."template") = 'object'),
	CONSTRAINT "matchups_actuals" CHECK("matchups"."actuals" IS NULL OR (
        json_type("matchups"."actuals", '$.user') IS 'object'
        AND json_type("matchups"."actuals", '$.opponent') IS 'object'
        AND json_type("matchups"."actuals", '$.throughDate') IS 'text'
        AND json_extract("matchups"."actuals", '$.throughDate') BETWEEN date("matchups"."start_date", '-1 day') AND "matchups"."end_date"
      ))
);
--> statement-breakpoint
CREATE INDEX `matchups_start_id` ON `matchups` (`start_date`,`id`);