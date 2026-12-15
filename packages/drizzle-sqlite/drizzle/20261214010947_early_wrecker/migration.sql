CREATE TABLE `pf_trigger_start_attempt` (
	`id` text(41) PRIMARY KEY,
	`attempt_details` text NOT NULL,
	`attempt_revision` integer NOT NULL,
	`next_attempt_at` real,
	`created_at` real DEFAULT (julianday('now')) NOT NULL,
	`updated_at` real DEFAULT (julianday('now')) NOT NULL,
	`created_by` text(256) DEFAULT 'SYSTEM' NOT NULL,
	`updated_by` text(256) DEFAULT 'SYSTEM' NOT NULL,
	`_deleted` integer DEFAULT false NOT NULL
);
--> statement-breakpoint
CREATE INDEX `pf_trigger_start_attempt_due_idx_idx` ON `pf_trigger_start_attempt` (`next_attempt_at`) WHERE _deleted = 0;--> statement-breakpoint
CREATE INDEX `pf_trigger_start_attempt_updated_at_id_idx` ON `pf_trigger_start_attempt` (`updated_at`,`id`);