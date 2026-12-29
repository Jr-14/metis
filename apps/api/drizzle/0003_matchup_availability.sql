CREATE TABLE `matchup_availability` (
	`matchup_id` text NOT NULL,
	`date` text NOT NULL,
	`nba_player_id` integer NOT NULL,
	`status` text NOT NULL,
	`display_name` text NOT NULL,
	`team_id` integer,
	PRIMARY KEY(`matchup_id`, `date`, `nba_player_id`),
	FOREIGN KEY (`matchup_id`) REFERENCES `matchups`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "matchup_availability_date" CHECK(date("matchup_availability"."date") IS "matchup_availability"."date"),
	CONSTRAINT "matchup_availability_player" CHECK("matchup_availability"."nba_player_id" > 0),
	CONSTRAINT "matchup_availability_status" CHECK("matchup_availability"."status" IN ('expected', 'out', 'questionable')),
	CONSTRAINT "matchup_availability_name" CHECK(length(trim("matchup_availability"."display_name")) > 0),
	CONSTRAINT "matchup_availability_team" CHECK("matchup_availability"."team_id" > 0)
);
