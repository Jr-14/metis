CREATE TABLE `matchup_comparisons` (
	`id` text PRIMARY KEY NOT NULL,
	`matchup_id` text NOT NULL,
	`request_key` text NOT NULL,
	`request_fingerprint` text NOT NULL,
	`matchup_revision` integer NOT NULL,
	`decision_date` text NOT NULL,
	`slot_id` integer NOT NULL,
	`candidate_ids` text NOT NULL,
	`snapshot` text NOT NULL,
	`result` text NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`matchup_id`) REFERENCES `matchups`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "matchup_comparisons_revision" CHECK("matchup_comparisons"."matchup_revision" > 0),
	CONSTRAINT "matchup_comparisons_decision_date" CHECK(date("matchup_comparisons"."decision_date") IS "matchup_comparisons"."decision_date"),
	CONSTRAINT "matchup_comparisons_slot" CHECK("matchup_comparisons"."slot_id" > 0),
	CONSTRAINT "matchup_comparisons_candidates" CHECK(json_array_length("matchup_comparisons"."candidate_ids") BETWEEN 2 AND 3),
	CONSTRAINT "matchup_comparisons_snapshot" CHECK(json_type("matchup_comparisons"."snapshot") IS 'object'),
	CONSTRAINT "matchup_comparisons_result" CHECK(json_type("matchup_comparisons"."result") IS 'object')
);
--> statement-breakpoint
CREATE UNIQUE INDEX `matchup_comparisons_request_key` ON `matchup_comparisons` (`matchup_id`,`request_key`);--> statement-breakpoint
CREATE INDEX `matchup_comparisons_order` ON `matchup_comparisons` (`matchup_id`,`created_at`,`id`);
--> statement-breakpoint
CREATE TRIGGER `matchup_comparisons_immutable_update`
BEFORE UPDATE ON `matchup_comparisons`
BEGIN
	SELECT RAISE(ABORT, 'saved comparisons are immutable');
END;
