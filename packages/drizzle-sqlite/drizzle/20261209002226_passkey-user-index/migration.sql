-- System baseline. Keep this directory name: existing databases have already recorded it.
CREATE TABLE `pf_calendar_period` (
	`id` text(41) PRIMARY KEY NOT NULL,
	`org_unit_id` text(41) NOT NULL,
	`period_kind` text(64) NOT NULL,
	`period_title` text collate nocase NOT NULL,
	`period_start` real NOT NULL,
	`period_end` real NOT NULL,
	`period_active` integer NOT NULL,
	`period_schedule` text,
	`created_at` real DEFAULT (julianday('now')) NOT NULL,
	`updated_at` real DEFAULT (julianday('now')) NOT NULL,
	`created_by` text(256) DEFAULT 'SYSTEM' NOT NULL,
	`updated_by` text(256) DEFAULT 'SYSTEM' NOT NULL,
	`_deleted` integer DEFAULT false NOT NULL,
	FOREIGN KEY (`org_unit_id`) REFERENCES `pf_org_unit`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "period_title_length_check" CHECK(length("pf_calendar_period"."period_title") <= 256)
);
--> statement-breakpoint
CREATE TABLE `pf_completed_job` (
	`id` text(41) PRIMARY KEY NOT NULL,
	`queue` text(512) NOT NULL,
	`job_id` text(1024) NOT NULL,
	`created_at` real DEFAULT (julianday('now')) NOT NULL,
	`updated_at` real DEFAULT (julianday('now')) NOT NULL,
	`created_by` text(256) DEFAULT 'SYSTEM' NOT NULL,
	`updated_by` text(256) DEFAULT 'SYSTEM' NOT NULL,
	`_deleted` integer DEFAULT false NOT NULL
);
--> statement-breakpoint
CREATE TABLE `pf_date_exception` (
	`id` text(41) PRIMARY KEY NOT NULL,
	`org_unit_id` text(41) NOT NULL,
	`exception_date` real NOT NULL,
	`exception_slots` text NOT NULL,
	`exception_note` text collate nocase,
	`created_at` real DEFAULT (julianday('now')) NOT NULL,
	`updated_at` real DEFAULT (julianday('now')) NOT NULL,
	`created_by` text(256) DEFAULT 'SYSTEM' NOT NULL,
	`updated_by` text(256) DEFAULT 'SYSTEM' NOT NULL,
	`_deleted` integer DEFAULT false NOT NULL,
	FOREIGN KEY (`org_unit_id`) REFERENCES `pf_org_unit`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `pf_document_store` (
	`id` text(41) PRIMARY KEY NOT NULL,
	`org_unit_id` text(41) NOT NULL,
	`name` text collate nocase NOT NULL,
	`path` text(2048) NOT NULL,
	`accepted_types` text,
	`size_limit` integer,
	`created_at` real DEFAULT (julianday('now')) NOT NULL,
	`updated_at` real DEFAULT (julianday('now')) NOT NULL,
	`created_by` text(256) DEFAULT 'SYSTEM' NOT NULL,
	`updated_by` text(256) DEFAULT 'SYSTEM' NOT NULL,
	`_deleted` integer DEFAULT false NOT NULL,
	FOREIGN KEY (`org_unit_id`) REFERENCES `pf_org_unit`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "name_length_check" CHECK(length("pf_document_store"."name") <= 1024)
);
--> statement-breakpoint
CREATE TABLE `pf_file` (
	`id` text(41) PRIMARY KEY NOT NULL,
	`document_store_id` text(41) NOT NULL,
	`file_size` integer,
	`media_kind` text(256),
	`upload_pending` integer DEFAULT true NOT NULL,
	`created_at` real DEFAULT (julianday('now')) NOT NULL,
	`updated_at` real DEFAULT (julianday('now')) NOT NULL,
	`created_by` text(256) DEFAULT 'SYSTEM' NOT NULL,
	`updated_by` text(256) DEFAULT 'SYSTEM' NOT NULL,
	`_deleted` integer DEFAULT false NOT NULL,
	FOREIGN KEY (`document_store_id`) REFERENCES `pf_document_store`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `pf_flow` (
	`id` text(41) PRIMARY KEY NOT NULL,
	`flow_key` text(128) NOT NULL,
	`source_step` text(41) NOT NULL,
	`target_step` text(41) NOT NULL,
	`condition` text collate nocase,
	`schedule` text collate nocase,
	`fallback_branch` integer DEFAULT false NOT NULL,
	`error_branch` integer DEFAULT false NOT NULL,
	`error_tags` text,
	`created_at` real DEFAULT (julianday('now')) NOT NULL,
	`updated_at` real DEFAULT (julianday('now')) NOT NULL,
	`created_by` text(256) DEFAULT 'SYSTEM' NOT NULL,
	`updated_by` text(256) DEFAULT 'SYSTEM' NOT NULL,
	`_deleted` integer DEFAULT false NOT NULL, `deadline_name` text(100), `interrupting` integer DEFAULT false NOT NULL,
	FOREIGN KEY (`source_step`) REFERENCES `pf_step`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`target_step`) REFERENCES `pf_step`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `pf_holiday_instance` (
	`id` text(41) PRIMARY KEY NOT NULL,
	`org_unit_id` text(41) NOT NULL,
	`holiday_title` text collate nocase NOT NULL,
	`holiday_rule` text NOT NULL,
	`holiday_date` real,
	`created_at` real DEFAULT (julianday('now')) NOT NULL,
	`updated_at` real DEFAULT (julianday('now')) NOT NULL,
	`created_by` text(256) DEFAULT 'SYSTEM' NOT NULL,
	`updated_by` text(256) DEFAULT 'SYSTEM' NOT NULL,
	`_deleted` integer DEFAULT false NOT NULL,
	FOREIGN KEY (`org_unit_id`) REFERENCES `pf_org_unit`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "holiday_title_length_check" CHECK(length("pf_holiday_instance"."holiday_title") <= 256)
);
--> statement-breakpoint
CREATE TABLE `pf_invitation` (
	`id` text(41) PRIMARY KEY NOT NULL,
	`invitation_id` text(128) NOT NULL,
	`email` text(320) NOT NULL,
	`created_at` real DEFAULT (julianday('now')) NOT NULL,
	`updated_at` real DEFAULT (julianday('now')) NOT NULL,
	`created_by` text(256) DEFAULT 'SYSTEM' NOT NULL,
	`updated_by` text(256) DEFAULT 'SYSTEM' NOT NULL,
	`_deleted` integer DEFAULT false NOT NULL
, `invitation_status` text(32) DEFAULT 'pending' NOT NULL, `invitation_source` text(32) DEFAULT 'legacy' NOT NULL, `invitation_pending_email` text(320), `invitation_accepted_at` real, `invitation_accepted_by_provider` text(64), `invitation_accepted_by_subject` text(256), `accepted_by_provider_user` text(41) REFERENCES pf_provider_user(id), `invitation_legacy_closed_at` real, `invitation_legacy_closure_reason` text(128), `registration_token_hash` text(64), `registration_encryption_version` integer, `registration_encryption_nonce` text(24), `registration_authentication_tag` text(32), `registration_encrypted_token` text collate nocase, `registration_link_expires_at` real, `registration_link_generated_at` real, `registration_link_generated_by` text(256), `registration_link_revealed_at` real, `registration_link_revealed_by` text(256), `registration_link_revoked_at` real, `registration_link_revoked_by` text(256), `registration_link_generation` integer);
--> statement-breakpoint
CREATE TABLE `pf_invitation_role` (
	`id` text(41) PRIMARY KEY NOT NULL,
	`invitation_id` text(41) NOT NULL,
	`role_id` text(41) NOT NULL,
	`created_at` real DEFAULT (julianday('now')) NOT NULL,
	`updated_at` real DEFAULT (julianday('now')) NOT NULL,
	`created_by` text(256) DEFAULT 'SYSTEM' NOT NULL,
	`updated_by` text(256) DEFAULT 'SYSTEM' NOT NULL,
	`_deleted` integer DEFAULT false NOT NULL,
	FOREIGN KEY (`invitation_id`) REFERENCES `pf_invitation`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`role_id`) REFERENCES `pf_role`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `pf_job_queue` (
	`id` text(41) PRIMARY KEY NOT NULL,
	`queue` text(512) NOT NULL,
	`job_payload` text NOT NULL,
	`job_attempts` integer DEFAULT 0 NOT NULL,
	`job_retry_limit` integer DEFAULT 5 NOT NULL,
	`available_at` real DEFAULT (julianday('now')) NOT NULL,
	`locked_until` real,
	`created_at` real DEFAULT (julianday('now')) NOT NULL,
	`updated_at` real DEFAULT (julianday('now')) NOT NULL,
	`created_by` text(256) DEFAULT 'SYSTEM' NOT NULL,
	`updated_by` text(256) DEFAULT 'SYSTEM' NOT NULL,
	`_deleted` integer DEFAULT false NOT NULL
, `claim_receipt` text(64), `terminal_at` real, `terminal_reason` text collate nocase, `terminal_outcome` text(32), `redriven_from` text(64));
--> statement-breakpoint
CREATE TABLE `pf_oauth_client` (
	`id` text(41) PRIMARY KEY NOT NULL,
	`client_id` text(128) NOT NULL,
	`client_secret_hash` text(256) NOT NULL,
	`audience` text(128) NOT NULL,
	`created_at` real DEFAULT (julianday('now')) NOT NULL,
	`updated_at` real DEFAULT (julianday('now')) NOT NULL,
	`created_by` text(256) DEFAULT 'SYSTEM' NOT NULL,
	`updated_by` text(256) DEFAULT 'SYSTEM' NOT NULL,
	`_deleted` integer DEFAULT false NOT NULL
, `workload_trust` text, `aws_role_bindings` text);
--> statement-breakpoint
CREATE TABLE `pf_oauth_provider` (
	`id` text(41) PRIMARY KEY NOT NULL,
	`provider_name` text(64) NOT NULL,
	`provider_config` text NOT NULL,
	`created_at` real DEFAULT (julianday('now')) NOT NULL,
	`updated_at` real DEFAULT (julianday('now')) NOT NULL,
	`created_by` text(256) DEFAULT 'SYSTEM' NOT NULL,
	`updated_by` text(256) DEFAULT 'SYSTEM' NOT NULL,
	`_deleted` integer DEFAULT false NOT NULL
);
--> statement-breakpoint
CREATE TABLE `pf_oauth_storage` (
	`id` text(41) PRIMARY KEY NOT NULL,
	`oauth_key` text(2048) NOT NULL,
	`key_kind` text(64) NOT NULL,
	`key_value` text NOT NULL,
	`key_expiry` real,
	`created_at` real DEFAULT (julianday('now')) NOT NULL,
	`updated_at` real DEFAULT (julianday('now')) NOT NULL,
	`created_by` text(256) DEFAULT 'SYSTEM' NOT NULL,
	`updated_by` text(256) DEFAULT 'SYSTEM' NOT NULL,
	`_deleted` integer DEFAULT false NOT NULL
);
--> statement-breakpoint
CREATE TABLE `pf_org_unit` (
	`id` text(41) PRIMARY KEY NOT NULL,
	`name` text collate nocase NOT NULL,
	`org_unit_level` text(64) NOT NULL,
	`parent_org_unit` text(41),
	`path` text(2048) NOT NULL,
	`acronym` text collate nocase,
	`timezone` text(64) DEFAULT 'UTC' NOT NULL,
	`start_day_of_week` integer DEFAULT 0,
	`created_at` real DEFAULT (julianday('now')) NOT NULL,
	`updated_at` real DEFAULT (julianday('now')) NOT NULL,
	`created_by` text(256) DEFAULT 'SYSTEM' NOT NULL,
	`updated_by` text(256) DEFAULT 'SYSTEM' NOT NULL,
	`_deleted` integer DEFAULT false NOT NULL,
	FOREIGN KEY (`parent_org_unit`) REFERENCES `pf_org_unit`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "name_length_check" CHECK(length("pf_org_unit"."name") <= 1024),
	CONSTRAINT "acronym_length_check" CHECK(length("pf_org_unit"."acronym") <= 64)
);
--> statement-breakpoint
CREATE TABLE `pf_permitted_client_role` (
	`id` text(41) PRIMARY KEY NOT NULL,
	`oauth_client_id` text(41) NOT NULL,
	`role_id` text(41) NOT NULL,
	`created_at` real DEFAULT (julianday('now')) NOT NULL,
	`updated_at` real DEFAULT (julianday('now')) NOT NULL,
	`created_by` text(256) DEFAULT 'SYSTEM' NOT NULL,
	`updated_by` text(256) DEFAULT 'SYSTEM' NOT NULL,
	`_deleted` integer DEFAULT false NOT NULL,
	FOREIGN KEY (`oauth_client_id`) REFERENCES `pf_oauth_client`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`role_id`) REFERENCES `pf_role`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `pf_permitted_role` (
	`id` text(41) PRIMARY KEY NOT NULL,
	`provider_user_id` text(41) NOT NULL,
	`role_id` text(41) NOT NULL,
	`created_at` real DEFAULT (julianday('now')) NOT NULL,
	`updated_at` real DEFAULT (julianday('now')) NOT NULL,
	`created_by` text(256) DEFAULT 'SYSTEM' NOT NULL,
	`updated_by` text(256) DEFAULT 'SYSTEM' NOT NULL,
	`_deleted` integer DEFAULT false NOT NULL,
	FOREIGN KEY (`provider_user_id`) REFERENCES `pf_provider_user`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`role_id`) REFERENCES `pf_role`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `pf_phase` (
	`id` text(41) PRIMARY KEY NOT NULL,
	`process_id` text(41) NOT NULL,
	`name` text collate nocase NOT NULL,
	`path` text(2048) NOT NULL,
	`phase_order` integer NOT NULL,
	`created_at` real DEFAULT (julianday('now')) NOT NULL,
	`updated_at` real DEFAULT (julianday('now')) NOT NULL,
	`created_by` text(256) DEFAULT 'SYSTEM' NOT NULL,
	`updated_by` text(256) DEFAULT 'SYSTEM' NOT NULL,
	`_deleted` integer DEFAULT false NOT NULL,
	FOREIGN KEY (`process_id`) REFERENCES `pf_process`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "name_length_check" CHECK(length("pf_phase"."name") <= 1024)
);
--> statement-breakpoint
CREATE TABLE `pf_process` (
	`id` text(41) PRIMARY KEY NOT NULL,
	`org_unit_id` text(41) NOT NULL,
	`name` text collate nocase NOT NULL,
	`path` text(2048) NOT NULL,
	`purpose` text collate nocase NOT NULL,
	`sla_value` integer,
	`sla_unit` text(16),
	`sla_warning` integer,
	`created_at` real DEFAULT (julianday('now')) NOT NULL,
	`updated_at` real DEFAULT (julianday('now')) NOT NULL,
	`created_by` text(256) DEFAULT 'SYSTEM' NOT NULL,
	`updated_by` text(256) DEFAULT 'SYSTEM' NOT NULL,
	`_deleted` integer DEFAULT false NOT NULL,
	FOREIGN KEY (`org_unit_id`) REFERENCES `pf_org_unit`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "name_length_check" CHECK(length("pf_process"."name") <= 1024)
);
--> statement-breakpoint
CREATE TABLE `pf_process_execution` (
	`id` text(41) PRIMARY KEY NOT NULL,
	`process_state_id` text(41) NOT NULL,
	`finished_at` real,
	`business_duration` integer,
	`abandoned_at` real,
	`abandoned_reason` text collate nocase,
	`created_at` real DEFAULT (julianday('now')) NOT NULL,
	`updated_at` real DEFAULT (julianday('now')) NOT NULL,
	`created_by` text(256) DEFAULT 'SYSTEM' NOT NULL,
	`updated_by` text(256) DEFAULT 'SYSTEM' NOT NULL,
	`_deleted` integer DEFAULT false NOT NULL, `without_waiting` integer DEFAULT false NOT NULL, `not_started_reason` text collate nocase, `restart_attempt_id` text(36),
	FOREIGN KEY (`process_state_id`) REFERENCES `pf_process_state`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `pf_provider_user` (
	`id` text(41) PRIMARY KEY NOT NULL,
	`user_id` text(41) NOT NULL,
	`email` text(320) NOT NULL,
	`name` text collate nocase NOT NULL,
	`first_name` text collate nocase NOT NULL,
	`last_name` text collate nocase NOT NULL,
	`picture` text(1024) NOT NULL,
	`locale` text(35) NOT NULL,
	`org_unit_id` text(41) NOT NULL,
	`created_at` real DEFAULT (julianday('now')) NOT NULL,
	`updated_at` real DEFAULT (julianday('now')) NOT NULL,
	`created_by` text(256) DEFAULT 'SYSTEM' NOT NULL,
	`updated_by` text(256) DEFAULT 'SYSTEM' NOT NULL,
	`_deleted` integer DEFAULT false NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `pf_user`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`org_unit_id`) REFERENCES `pf_org_unit`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "name_length_check" CHECK(length("pf_provider_user"."name") <= 1024),
	CONSTRAINT "first_name_length_check" CHECK(length("pf_provider_user"."first_name") <= 128),
	CONSTRAINT "last_name_length_check" CHECK(length("pf_provider_user"."last_name") <= 128)
);
--> statement-breakpoint
CREATE TABLE `pf_provider_user_role` (
	`id` text(41) PRIMARY KEY NOT NULL,
	`provider_user_id` text(41) NOT NULL,
	`role_id` text(41) NOT NULL,
	`created_at` real DEFAULT (julianday('now')) NOT NULL,
	`updated_at` real DEFAULT (julianday('now')) NOT NULL,
	`created_by` text(256) DEFAULT 'SYSTEM' NOT NULL,
	`updated_by` text(256) DEFAULT 'SYSTEM' NOT NULL,
	`_deleted` integer DEFAULT false NOT NULL,
	FOREIGN KEY (`provider_user_id`) REFERENCES `pf_provider_user`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`role_id`) REFERENCES `pf_role`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `pf_role` (
	`id` text(41) PRIMARY KEY NOT NULL,
	`org_unit_id` text(41) NOT NULL,
	`name` text collate nocase NOT NULL,
	`path` text(2048) NOT NULL,
	`created_at` real DEFAULT (julianday('now')) NOT NULL,
	`updated_at` real DEFAULT (julianday('now')) NOT NULL,
	`created_by` text(256) DEFAULT 'SYSTEM' NOT NULL,
	`updated_by` text(256) DEFAULT 'SYSTEM' NOT NULL,
	`_deleted` integer DEFAULT false NOT NULL,
	FOREIGN KEY (`org_unit_id`) REFERENCES `pf_org_unit`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "name_length_check" CHECK(length("pf_role"."name") <= 1024)
);
--> statement-breakpoint
CREATE TABLE `pf_role_responsibility` (
	`id` text(41) PRIMARY KEY NOT NULL,
	`process_id` text(41) NOT NULL,
	`role_id` text(41) NOT NULL,
	`responsibility` text collate nocase NOT NULL,
	`responsibility_order` integer NOT NULL,
	`created_at` real DEFAULT (julianday('now')) NOT NULL,
	`updated_at` real DEFAULT (julianday('now')) NOT NULL,
	`created_by` text(256) DEFAULT 'SYSTEM' NOT NULL,
	`updated_by` text(256) DEFAULT 'SYSTEM' NOT NULL,
	`_deleted` integer DEFAULT false NOT NULL,
	FOREIGN KEY (`process_id`) REFERENCES `pf_process`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`role_id`) REFERENCES `pf_role`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `pf_scheduled_flow` (
	`id` text(41) PRIMARY KEY NOT NULL,
	`process_execution_id` text(41) NOT NULL,
	`source_step` text(41) NOT NULL,
	`target_step` text(41),
	`scheduled_at` real,
	`for_each_barrier` integer DEFAULT false NOT NULL,
	`created_at` real DEFAULT (julianday('now')) NOT NULL,
	`updated_at` real DEFAULT (julianday('now')) NOT NULL,
	`created_by` text(256) DEFAULT 'SYSTEM' NOT NULL,
	`updated_by` text(256) DEFAULT 'SYSTEM' NOT NULL,
	`_deleted` integer DEFAULT false NOT NULL, `completed_by_role` text(41) REFERENCES pf_role(id),
	FOREIGN KEY (`process_execution_id`) REFERENCES `pf_process_execution`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`source_step`) REFERENCES `pf_step`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`target_step`) REFERENCES `pf_step`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `pf_step` (
	`id` text(41) PRIMARY KEY NOT NULL,
	`name` text collate nocase NOT NULL,
	`path` text(2048) NOT NULL,
	`purpose` text collate nocase NOT NULL,
	`process_id` text(41) NOT NULL,
	`role_id` text(41),
	`form_fields` integer,
	`phase_id` text(41),
	`sla_value` integer,
	`sla_unit` text(16),
	`sla_warning` integer,
	`has_for_each` integer DEFAULT false NOT NULL,
	`embedded` integer DEFAULT false NOT NULL,
	`retry_limit` integer,
	`created_at` real DEFAULT (julianday('now')) NOT NULL,
	`updated_at` real DEFAULT (julianday('now')) NOT NULL,
	`created_by` text(256) DEFAULT 'SYSTEM' NOT NULL,
	`updated_by` text(256) DEFAULT 'SYSTEM' NOT NULL,
	`_deleted` integer DEFAULT false NOT NULL,
	FOREIGN KEY (`process_id`) REFERENCES `pf_process`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`role_id`) REFERENCES `pf_role`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`phase_id`) REFERENCES `pf_phase`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "name_length_check" CHECK(length("pf_step"."name") <= 1024)
);
--> statement-breakpoint
CREATE TABLE `pf_step_document_store` (
	`id` text(41) PRIMARY KEY NOT NULL,
	`step_id` text(41) NOT NULL,
	`document_store_id` text(41) NOT NULL,
	`created_at` real DEFAULT (julianday('now')) NOT NULL,
	`updated_at` real DEFAULT (julianday('now')) NOT NULL,
	`created_by` text(256) DEFAULT 'SYSTEM' NOT NULL,
	`updated_by` text(256) DEFAULT 'SYSTEM' NOT NULL,
	`_deleted` integer DEFAULT false NOT NULL,
	FOREIGN KEY (`step_id`) REFERENCES `pf_step`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`document_store_id`) REFERENCES `pf_document_store`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `pf_user` (
	`id` text(41) PRIMARY KEY NOT NULL,
	`provider` text(128) NOT NULL,
	`sub` text(256) NOT NULL,
	`created_at` real DEFAULT (julianday('now')) NOT NULL,
	`updated_at` real DEFAULT (julianday('now')) NOT NULL,
	`created_by` text(256) DEFAULT 'SYSTEM' NOT NULL,
	`updated_by` text(256) DEFAULT 'SYSTEM' NOT NULL,
	`_deleted` integer DEFAULT false NOT NULL
);
--> statement-breakpoint
CREATE TABLE `pf_user_settings` (
	`id` text(41) PRIMARY KEY NOT NULL,
	`user_id` text(41) NOT NULL,
	`notification_preference` text NOT NULL,
	`created_at` real DEFAULT (julianday('now')) NOT NULL,
	`updated_at` real DEFAULT (julianday('now')) NOT NULL,
	`created_by` text(256) DEFAULT 'SYSTEM' NOT NULL,
	`updated_by` text(256) DEFAULT 'SYSTEM' NOT NULL,
	`_deleted` integer DEFAULT false NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `pf_user`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `pf_weekly_schedule` (
	`id` text(41) PRIMARY KEY NOT NULL,
	`org_unit_id` text(41) NOT NULL,
	`day_of_week` integer NOT NULL,
	`time_ranges` text NOT NULL,
	`created_at` real DEFAULT (julianday('now')) NOT NULL,
	`updated_at` real DEFAULT (julianday('now')) NOT NULL,
	`created_by` text(256) DEFAULT 'SYSTEM' NOT NULL,
	`updated_by` text(256) DEFAULT 'SYSTEM' NOT NULL,
	`_deleted` integer DEFAULT false NOT NULL,
	FOREIGN KEY (`org_unit_id`) REFERENCES `pf_org_unit`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `pf_external_participant` (
	`id` text(41) PRIMARY KEY NOT NULL,
	`email` text(320) NOT NULL,
	`created_at` real DEFAULT (julianday('now')) NOT NULL,
	`updated_at` real DEFAULT (julianday('now')) NOT NULL,
	`created_by` text(256) DEFAULT 'SYSTEM' NOT NULL,
	`updated_by` text(256) DEFAULT 'SYSTEM' NOT NULL,
	`_deleted` integer DEFAULT false NOT NULL
);
--> statement-breakpoint
CREATE TABLE `pf_step_supporting_role` (
	`id` text(41) PRIMARY KEY NOT NULL,
	`step_id` text(41) NOT NULL,
	`role_id` text(41) NOT NULL,
	`created_at` real DEFAULT (julianday('now')) NOT NULL,
	`updated_at` real DEFAULT (julianday('now')) NOT NULL,
	`created_by` text(256) DEFAULT 'SYSTEM' NOT NULL,
	`updated_by` text(256) DEFAULT 'SYSTEM' NOT NULL,
	`_deleted` integer DEFAULT false NOT NULL,
	FOREIGN KEY (`step_id`) REFERENCES `pf_step`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`role_id`) REFERENCES `pf_role`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `pf_public_completion_invitation_attempt` (
	`id` text(41) PRIMARY KEY NOT NULL,
	`to_do_id` text(41) NOT NULL,
	`email` text(320) NOT NULL,
	`provider_message_id` text(256),
	`provider_sent_to` text collate nocase,
	`created_at` real DEFAULT (julianday('now')) NOT NULL,
	`updated_at` real DEFAULT (julianday('now')) NOT NULL,
	`created_by` text(256) DEFAULT 'SYSTEM' NOT NULL,
	`updated_by` text(256) DEFAULT 'SYSTEM' NOT NULL,
	`_deleted` integer DEFAULT false NOT NULL, `delivery_status` text(32), `delivery_event_id` text(256), `delivery_failure_kind` text(64), `delivery_failure_reason` text collate nocase,
	FOREIGN KEY (`to_do_id`) REFERENCES `pf_to_do`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE "pf_process_state" (
	`id` text(41) PRIMARY KEY,
	`process_id` text(41) NOT NULL,
	`start_step` text(41) NOT NULL,
	`state` text NOT NULL,
	`started_by_user` text(41),
	`started_by_external_participant` text(41),
	`started_by_role` text(41),
	`created_at` real DEFAULT (julianday('now')) NOT NULL,
	`updated_at` real DEFAULT (julianday('now')) NOT NULL,
	`created_by` text(256) DEFAULT 'SYSTEM' NOT NULL,
	`updated_by` text(256) DEFAULT 'SYSTEM' NOT NULL,
	`_deleted` integer DEFAULT false NOT NULL,
	CONSTRAINT `pf_process_state_process_id_pf_process_id_fk` FOREIGN KEY (`process_id`) REFERENCES `pf_process`(`id`),
	CONSTRAINT `pf_process_state_start_step_pf_step_id_fk` FOREIGN KEY (`start_step`) REFERENCES `pf_step`(`id`),
	CONSTRAINT `pf_process_state_started_by_user_pf_user_id_fk` FOREIGN KEY (`started_by_user`) REFERENCES `pf_user`(`id`),
	CONSTRAINT `pf_process_state_started_by_external_participant_pf_external_participant_id_fk` FOREIGN KEY (`started_by_external_participant`) REFERENCES `pf_external_participant`(`id`),
	CONSTRAINT `pf_process_state_started_by_role_pf_role_id_fk` FOREIGN KEY (`started_by_role`) REFERENCES `pf_role`(`id`),
	CONSTRAINT "single_starter_check" CHECK("started_by_user" is null or "started_by_external_participant" is null)
);
--> statement-breakpoint
CREATE TABLE "pf_to_do" (
	`id` text(41) PRIMARY KEY,
	`process_execution_id` text(41) NOT NULL,
	`flow_id` text(41) NOT NULL,
	`completed_by_user` text(41),
	`completed_by_external_participant` text(41),
	`assigned_to_provider_user` text(41),
	`business_duration` integer,
	`sla_target_at` real,
	`sla_warning_at` real,
	`failure_reason` text collate nocase,
	`correction_required_at` real,
	`correction_failure_reason` text collate nocase,
	`correction_invitation_attempt_id` text(41),
	`item_data` text,
	`barrier_scheduled_flow_id` text(41),
	`completed_by_role` text(41),
	`created_at` real DEFAULT (julianday('now')) NOT NULL,
	`updated_at` real DEFAULT (julianday('now')) NOT NULL,
	`created_by` text(256) DEFAULT 'SYSTEM' NOT NULL,
	`updated_by` text(256) DEFAULT 'SYSTEM' NOT NULL,
	`_deleted` integer DEFAULT false NOT NULL, `not_started_reason` text collate nocase, `external_write_attempt_id` text(36), `restart_attempt_id` text(36), `interrupted_at` real, `completion_fingerprint` text(64),
	CONSTRAINT `pf_to_do_process_execution_id_pf_process_execution_id_fk` FOREIGN KEY (`process_execution_id`) REFERENCES `pf_process_execution`(`id`),
	CONSTRAINT `pf_to_do_flow_id_pf_flow_id_fk` FOREIGN KEY (`flow_id`) REFERENCES `pf_flow`(`id`),
	CONSTRAINT `pf_to_do_completed_by_user_pf_user_id_fk` FOREIGN KEY (`completed_by_user`) REFERENCES `pf_user`(`id`),
	CONSTRAINT `pf_to_do_completed_by_external_participant_pf_external_participant_id_fk` FOREIGN KEY (`completed_by_external_participant`) REFERENCES `pf_external_participant`(`id`),
	CONSTRAINT `pf_to_do_assigned_to_provider_user_pf_provider_user_id_fk` FOREIGN KEY (`assigned_to_provider_user`) REFERENCES `pf_provider_user`(`id`),
	CONSTRAINT `pf_to_do_completed_by_role_pf_role_id_fk` FOREIGN KEY (`completed_by_role`) REFERENCES `pf_role`(`id`),
	CONSTRAINT "single_completer_check" CHECK("completed_by_user" is null or "completed_by_external_participant" is null)
);
--> statement-breakpoint
CREATE TABLE "pf_passkey_credential" (
	`id` text(41) PRIMARY KEY,
	`user_id` text(41) NOT NULL,
	`passkey_credential_id` text(2048) NOT NULL,
	`passkey_public_key` text(2048) NOT NULL,
	`signature_counter` text(16) NOT NULL,
	`passkey_transports` text,
	`created_at` real DEFAULT (julianday('now')) NOT NULL,
	`updated_at` real DEFAULT (julianday('now')) NOT NULL,
	`created_by` text(256) DEFAULT 'SYSTEM' NOT NULL,
	`updated_by` text(256) DEFAULT 'SYSTEM' NOT NULL,
	`_deleted` integer DEFAULT false NOT NULL, `passkey_name` text(128), `passkey_last_used_at` real,
	CONSTRAINT `fk_pf_passkey_credential_user_id_pf_user_id_fk` FOREIGN KEY (`user_id`) REFERENCES `pf_user`(`id`)
);
--> statement-breakpoint
CREATE TABLE `pf_registration_session` (
	`id` text(41) PRIMARY KEY,
	`registration_session_token_hash` text(64) NOT NULL,
	`invitation_id` text(41) NOT NULL,
	`registration_link_generation` integer NOT NULL,
	`registration_session_expires_at` real NOT NULL,
	`created_at` real DEFAULT (julianday('now')) NOT NULL,
	`updated_at` real DEFAULT (julianday('now')) NOT NULL,
	`created_by` text(256) DEFAULT 'SYSTEM' NOT NULL,
	`updated_by` text(256) DEFAULT 'SYSTEM' NOT NULL,
	`_deleted` integer DEFAULT false NOT NULL,
	CONSTRAINT `fk_pf_registration_session_invitation_id_pf_invitation_id_fk` FOREIGN KEY (`invitation_id`) REFERENCES `pf_invitation`(`id`)
);
--> statement-breakpoint
CREATE TABLE `pf_delegation` (
	`id` text(41) PRIMARY KEY,
	`owner_provider_user` text(41) NOT NULL,
	`delegation_name` text(128) NOT NULL,
	`active_delegation_name` text(128),
	`secret_revoked_at` real,
	`created_at` real DEFAULT (julianday('now')) NOT NULL,
	`updated_at` real DEFAULT (julianday('now')) NOT NULL,
	`created_by` text(256) DEFAULT 'SYSTEM' NOT NULL,
	`updated_by` text(256) DEFAULT 'SYSTEM' NOT NULL,
	`_deleted` integer DEFAULT false NOT NULL, `view_only` integer DEFAULT false NOT NULL,
	CONSTRAINT `fk_pf_delegation_owner_provider_user_pf_provider_user_id_fk` FOREIGN KEY (`owner_provider_user`) REFERENCES `pf_provider_user`(`id`)
);
--> statement-breakpoint
CREATE TABLE `pf_delegation_history` (
	`id` text(41) PRIMARY KEY,
	`delegation_id` text(41) NOT NULL,
	`secret_generation_id` text(41) NOT NULL,
	`actor_provider_user` text(41) NOT NULL,
	`delegation_event` text(32) NOT NULL,
	`secret_issued_at` real NOT NULL,
	`created_at` real DEFAULT (julianday('now')) NOT NULL,
	`updated_at` real DEFAULT (julianday('now')) NOT NULL,
	`created_by` text(256) DEFAULT 'SYSTEM' NOT NULL,
	`updated_by` text(256) DEFAULT 'SYSTEM' NOT NULL,
	`_deleted` integer DEFAULT false NOT NULL, `old_delegation_name` text(128), `new_delegation_name` text(128), `actor_delegation` text(41) REFERENCES pf_delegation(id), `actor_secret_generation` text(41) REFERENCES pf_secret_generation(id),
	CONSTRAINT `fk_pf_delegation_history_delegation_id_pf_delegation_id_fk` FOREIGN KEY (`delegation_id`) REFERENCES `pf_delegation`(`id`),
	CONSTRAINT `fk_pf_delegation_history_secret_generation_id_pf_secret_generation_id_fk` FOREIGN KEY (`secret_generation_id`) REFERENCES `pf_secret_generation`(`id`),
	CONSTRAINT `fk_pf_delegation_history_actor_provider_user_pf_provider_user_id_fk` FOREIGN KEY (`actor_provider_user`) REFERENCES `pf_provider_user`(`id`)
);
--> statement-breakpoint
CREATE TABLE `pf_secret_generation` (
	`id` text(41) PRIMARY KEY,
	`delegation_id` text(41) NOT NULL,
	`secret_verifier` text(64) NOT NULL,
	`secret_issued_at` real NOT NULL,
	`secret_expires_at` real NOT NULL,
	`secret_revoked_at` real,
	`secret_last_used_at` real,
	`created_at` real DEFAULT (julianday('now')) NOT NULL,
	`updated_at` real DEFAULT (julianday('now')) NOT NULL,
	`created_by` text(256) DEFAULT 'SYSTEM' NOT NULL,
	`updated_by` text(256) DEFAULT 'SYSTEM' NOT NULL,
	`_deleted` integer DEFAULT false NOT NULL, `parent_secret_generation` text(41) REFERENCES pf_secret_generation(id),
	CONSTRAINT `fk_pf_secret_generation_delegation_id_pf_delegation_id_fk` FOREIGN KEY (`delegation_id`) REFERENCES `pf_delegation`(`id`)
);
--> statement-breakpoint
CREATE TABLE pf_secret_generation_ancestor (
  generation_id text(41) NOT NULL REFERENCES pf_secret_generation(id),
  ancestor_id text(41) NOT NULL REFERENCES pf_secret_generation(id),
  PRIMARY KEY (generation_id, ancestor_id)
);
--> statement-breakpoint
CREATE TABLE `pf_not_started_job` (
	`id` text(41) PRIMARY KEY,
	`queue` text(512) NOT NULL,
	`job_id` text(1024) NOT NULL,
	`not_started_reason` text collate nocase NOT NULL,
	`created_at` real DEFAULT (julianday('now')) NOT NULL,
	`updated_at` real DEFAULT (julianday('now')) NOT NULL,
	`created_by` text(256) DEFAULT 'SYSTEM' NOT NULL,
	`updated_by` text(256) DEFAULT 'SYSTEM' NOT NULL,
	`_deleted` integer DEFAULT false NOT NULL
);
--> statement-breakpoint
CREATE TABLE `pf_process_visibility` (
	`id` text(41) PRIMARY KEY,
	`process_id` text(41) NOT NULL,
	`replication_scope` text(64) NOT NULL,
	`created_at` real DEFAULT (julianday('now')) NOT NULL,
	`updated_at` real DEFAULT (julianday('now')) NOT NULL,
	`created_by` text(256) DEFAULT 'SYSTEM' NOT NULL,
	`updated_by` text(256) DEFAULT 'SYSTEM' NOT NULL,
	`_deleted` integer DEFAULT false NOT NULL,
	CONSTRAINT `fk_pf_process_visibility_process_id_pf_process_id_fk` FOREIGN KEY (`process_id`) REFERENCES `pf_process`(`id`)
);
--> statement-breakpoint
CREATE TABLE `pf_queue_job_lifecycle` (
	`id` text(41) PRIMARY KEY,
	`queue` text(512) NOT NULL,
	`job_id` text(1024) NOT NULL,
	`job_lifecycle` text NOT NULL,
	`terminal_at` real,
	`created_at` real DEFAULT (julianday('now')) NOT NULL,
	`updated_at` real DEFAULT (julianday('now')) NOT NULL,
	`created_by` text(256) DEFAULT 'SYSTEM' NOT NULL,
	`updated_by` text(256) DEFAULT 'SYSTEM' NOT NULL,
	`_deleted` integer DEFAULT false NOT NULL
);
--> statement-breakpoint
CREATE TABLE `pf_task_deadline` (
	`id` text(41) PRIMARY KEY,
	`owner_to_do` text(41) NOT NULL,
	`flow_id` text(41) NOT NULL,
	`deadline_name` text(100) NOT NULL,
	`scheduled_at` real NOT NULL,
	`triggered_at` real,
	`disarmed_at` real,
	`created_at` real DEFAULT (julianday('now')) NOT NULL,
	`updated_at` real DEFAULT (julianday('now')) NOT NULL,
	`created_by` text(256) DEFAULT 'SYSTEM' NOT NULL,
	`updated_by` text(256) DEFAULT 'SYSTEM' NOT NULL,
	`_deleted` integer DEFAULT false NOT NULL, `interrupting` integer DEFAULT false NOT NULL,
	CONSTRAINT `fk_pf_task_deadline_owner_to_do_pf_to_do_id_fk` FOREIGN KEY (`owner_to_do`) REFERENCES `pf_to_do`(`id`),
	CONSTRAINT `fk_pf_task_deadline_flow_id_pf_flow_id_fk` FOREIGN KEY (`flow_id`) REFERENCES `pf_flow`(`id`)
);
--> statement-breakpoint
CREATE TABLE `pf_audit_event` (
	`id` text(41) PRIMARY KEY,
	`audit_kind` text(16) NOT NULL,
	`occurred_at` real NOT NULL,
	`audit_details` text NOT NULL,
	`created_at` real DEFAULT (julianday('now')) NOT NULL,
	`updated_at` real DEFAULT (julianday('now')) NOT NULL,
	`created_by` text(256) DEFAULT 'SYSTEM' NOT NULL,
	`updated_by` text(256) DEFAULT 'SYSTEM' NOT NULL,
	`_deleted` integer DEFAULT false NOT NULL
);
--> statement-breakpoint
CREATE INDEX `pf_calendar_period_kinddateidx_idx` ON `pf_calendar_period` (`period_kind`,`period_start`,`period_end`) WHERE _deleted = 0;
--> statement-breakpoint
CREATE INDEX `pf_calendar_period_updated_at_id_idx` ON `pf_calendar_period` (`updated_at`,`id`);
--> statement-breakpoint
CREATE UNIQUE INDEX `pf_completed_job_job_id_ix_idx` ON `pf_completed_job` (`queue`,`job_id`) WHERE _deleted = 0;
--> statement-breakpoint
CREATE INDEX `pf_completed_job_updated_at_id_idx` ON `pf_completed_job` (`updated_at`,`id`);
--> statement-breakpoint
CREATE UNIQUE INDEX `pf_date_exception_orgunitdateidx_idx` ON `pf_date_exception` (`org_unit_id`,`exception_date`) WHERE _deleted = 0;
--> statement-breakpoint
CREATE INDEX `pf_date_exception_updated_at_id_idx` ON `pf_date_exception` (`updated_at`,`id`);
--> statement-breakpoint
CREATE UNIQUE INDEX `pf_document_store_pathidx_idx` ON `pf_document_store` (`path`) WHERE _deleted = 0;
--> statement-breakpoint
CREATE INDEX `pf_document_store_updated_at_id_idx` ON `pf_document_store` (`updated_at`,`id`);
--> statement-breakpoint
CREATE INDEX `pf_file_updated_at_id_idx` ON `pf_file` (`updated_at`,`id`);
--> statement-breakpoint
CREATE INDEX `pf_flow_sourcetargetidx_idx` ON `pf_flow` (`source_step`,`target_step`) WHERE _deleted = 0;
--> statement-breakpoint
CREATE UNIQUE INDEX `pf_flow_flowkeyidx_idx` ON `pf_flow` (`flow_key`) WHERE _deleted = 0;
--> statement-breakpoint
CREATE INDEX `pf_flow_updated_at_id_idx` ON `pf_flow` (`updated_at`,`id`);
--> statement-breakpoint
CREATE UNIQUE INDEX `pf_holiday_instance_orgunittitleidx_idx` ON `pf_holiday_instance` (`org_unit_id`,`holiday_title`) WHERE _deleted = 0;
--> statement-breakpoint
CREATE INDEX `pf_holiday_instance_updated_at_id_idx` ON `pf_holiday_instance` (`updated_at`,`id`);
--> statement-breakpoint
CREATE UNIQUE INDEX `pf_invitation_invitationididx_idx` ON `pf_invitation` (`invitation_id`) WHERE _deleted = 0;
--> statement-breakpoint
CREATE INDEX `pf_invitation_updated_at_id_idx` ON `pf_invitation` (`updated_at`,`id`);
--> statement-breakpoint
CREATE UNIQUE INDEX `pf_invitation_role_invitationroleidx_idx` ON `pf_invitation_role` (`invitation_id`,`role_id`) WHERE _deleted = 0;
--> statement-breakpoint
CREATE INDEX `pf_invitation_role_updated_at_id_idx` ON `pf_invitation_role` (`updated_at`,`id`);
--> statement-breakpoint
CREATE INDEX `pf_job_queue_ready_idx_idx` ON `pf_job_queue` (`queue`,`locked_until`,`job_attempts`,`available_at`) WHERE _deleted = 0;
--> statement-breakpoint
CREATE INDEX `pf_job_queue_updated_at_id_idx` ON `pf_job_queue` (`updated_at`,`id`);
--> statement-breakpoint
CREATE UNIQUE INDEX `pf_oauth_client_clientididx_idx` ON `pf_oauth_client` (`client_id`) WHERE _deleted = 0;
--> statement-breakpoint
CREATE INDEX `pf_oauth_client_updated_at_id_idx` ON `pf_oauth_client` (`updated_at`,`id`);
--> statement-breakpoint
CREATE UNIQUE INDEX `pf_oauth_provider_nameidx_idx` ON `pf_oauth_provider` (`provider_name`) WHERE _deleted = 0;
--> statement-breakpoint
CREATE INDEX `pf_oauth_provider_updated_at_id_idx` ON `pf_oauth_provider` (`updated_at`,`id`);
--> statement-breakpoint
CREATE UNIQUE INDEX `pf_oauth_storage_keyidx_idx` ON `pf_oauth_storage` (`oauth_key`);
--> statement-breakpoint
CREATE INDEX `pf_oauth_storage_updated_at_id_idx` ON `pf_oauth_storage` (`updated_at`,`id`);
--> statement-breakpoint
CREATE UNIQUE INDEX `pf_org_unit_pathidx_idx` ON `pf_org_unit` (`path`) WHERE _deleted = 0;
--> statement-breakpoint
CREATE INDEX `pf_org_unit_updated_at_id_idx` ON `pf_org_unit` (`updated_at`,`id`);
--> statement-breakpoint
CREATE UNIQUE INDEX `pf_permitted_client_role_oauthclientroleidx_idx` ON `pf_permitted_client_role` (`oauth_client_id`,`role_id`) WHERE _deleted = 0;
--> statement-breakpoint
CREATE INDEX `pf_permitted_client_role_updated_at_id_idx` ON `pf_permitted_client_role` (`updated_at`,`id`);
--> statement-breakpoint
CREATE UNIQUE INDEX `pf_permitted_role_provideruserroleidx_idx` ON `pf_permitted_role` (`provider_user_id`,`role_id`) WHERE _deleted = 0;
--> statement-breakpoint
CREATE INDEX `pf_permitted_role_updated_at_id_idx` ON `pf_permitted_role` (`updated_at`,`id`);
--> statement-breakpoint
CREATE UNIQUE INDEX `pf_phase_pathidx_idx` ON `pf_phase` (`path`) WHERE _deleted = 0;
--> statement-breakpoint
CREATE INDEX `pf_phase_updated_at_id_idx` ON `pf_phase` (`updated_at`,`id`);
--> statement-breakpoint
CREATE UNIQUE INDEX `pf_process_pathidx_idx` ON `pf_process` (`path`) WHERE _deleted = 0;
--> statement-breakpoint
CREATE INDEX `pf_process_updated_at_id_idx` ON `pf_process` (`updated_at`,`id`);
--> statement-breakpoint
CREATE INDEX `pf_process_execution_updated_at_id_idx` ON `pf_process_execution` (`updated_at`,`id`);
--> statement-breakpoint
CREATE UNIQUE INDEX `pf_provider_user_emailidx_idx` ON `pf_provider_user` (`email`) WHERE _deleted = 0;
--> statement-breakpoint
CREATE UNIQUE INDEX `pf_provider_user_user_unique_idx` ON `pf_provider_user` (`user_id`) WHERE _deleted = 0;
--> statement-breakpoint
CREATE INDEX `pf_provider_user_updated_at_id_idx` ON `pf_provider_user` (`updated_at`,`id`);
--> statement-breakpoint
CREATE UNIQUE INDEX `pf_provider_user_role_provideruserroleidx_idx` ON `pf_provider_user_role` (`provider_user_id`,`role_id`) WHERE _deleted = 0;
--> statement-breakpoint
CREATE INDEX `pf_provider_user_role_updated_at_id_idx` ON `pf_provider_user_role` (`updated_at`,`id`);
--> statement-breakpoint
CREATE UNIQUE INDEX `pf_role_pathidx_idx` ON `pf_role` (`path`) WHERE _deleted = 0;
--> statement-breakpoint
CREATE UNIQUE INDEX `pf_role_orgunitunameidx_idx` ON `pf_role` (`org_unit_id`,`name`) WHERE _deleted = 0;
--> statement-breakpoint
CREATE INDEX `pf_role_updated_at_id_idx` ON `pf_role` (`updated_at`,`id`);
--> statement-breakpoint
CREATE UNIQUE INDEX `pf_role_responsibility_processroleidx_idx` ON `pf_role_responsibility` (`process_id`,`role_id`) WHERE _deleted = 0;
--> statement-breakpoint
CREATE INDEX `pf_role_responsibility_updated_at_id_idx` ON `pf_role_responsibility` (`updated_at`,`id`);
--> statement-breakpoint
CREATE INDEX `pf_scheduled_flow_updated_at_id_idx` ON `pf_scheduled_flow` (`updated_at`,`id`);
--> statement-breakpoint
CREATE UNIQUE INDEX `pf_step_pathidx_idx` ON `pf_step` (`path`) WHERE _deleted = 0;
--> statement-breakpoint
CREATE INDEX `pf_step_updated_at_id_idx` ON `pf_step` (`updated_at`,`id`);
--> statement-breakpoint
CREATE UNIQUE INDEX `pf_step_document_store_stepdocstoreidx_idx` ON `pf_step_document_store` (`step_id`,`document_store_id`) WHERE _deleted = 0;
--> statement-breakpoint
CREATE INDEX `pf_step_document_store_updated_at_id_idx` ON `pf_step_document_store` (`updated_at`,`id`);
--> statement-breakpoint
CREATE UNIQUE INDEX `pf_user_uniquesub_idx` ON `pf_user` (`provider`,`sub`) WHERE _deleted = 0;
--> statement-breakpoint
CREATE INDEX `pf_user_updated_at_id_idx` ON `pf_user` (`updated_at`,`id`);
--> statement-breakpoint
CREATE UNIQUE INDEX `pf_user_settings_user_unique_idx` ON `pf_user_settings` (`user_id`) WHERE _deleted = 0;
--> statement-breakpoint
CREATE INDEX `pf_user_settings_updated_at_id_idx` ON `pf_user_settings` (`updated_at`,`id`);
--> statement-breakpoint
CREATE UNIQUE INDEX `pf_weekly_schedule_orgunitdayidx_idx` ON `pf_weekly_schedule` (`org_unit_id`,`day_of_week`) WHERE _deleted = 0;
--> statement-breakpoint
CREATE INDEX `pf_weekly_schedule_updated_at_id_idx` ON `pf_weekly_schedule` (`updated_at`,`id`);
--> statement-breakpoint
CREATE UNIQUE INDEX `pf_external_participant_emailidx_idx` ON `pf_external_participant` (`email`) WHERE _deleted = 0;
--> statement-breakpoint
CREATE INDEX `pf_external_participant_updated_at_id_idx` ON `pf_external_participant` (`updated_at`,`id`);
--> statement-breakpoint
CREATE UNIQUE INDEX `pf_step_supporting_role_steproleidx_idx` ON `pf_step_supporting_role` (`step_id`,`role_id`) WHERE _deleted = 0;
--> statement-breakpoint
CREATE INDEX `pf_step_supporting_role_updated_at_id_idx` ON `pf_step_supporting_role` (`updated_at`,`id`);
--> statement-breakpoint
CREATE INDEX `pf_public_completion_invitation_attempt_todoidx_idx` ON `pf_public_completion_invitation_attempt` (`to_do_id`) WHERE _deleted = 0;
--> statement-breakpoint
CREATE INDEX `pf_public_completion_invitation_attempt_updated_at_id_idx` ON `pf_public_completion_invitation_attempt` (`updated_at`,`id`);
--> statement-breakpoint
CREATE INDEX `pf_process_state_updated_at_id_idx` ON `pf_process_state` (`updated_at`,`id`);
--> statement-breakpoint
CREATE INDEX `pf_to_do_updated_at_id_idx` ON `pf_to_do` (`updated_at`,`id`);
--> statement-breakpoint
CREATE UNIQUE INDEX `pf_passkey_credential_credentialidx_idx` ON `pf_passkey_credential` (`passkey_credential_id`) WHERE _deleted = 0;
--> statement-breakpoint
CREATE INDEX `pf_passkey_credential_updated_at_id_idx` ON `pf_passkey_credential` (`updated_at`,`id`);
--> statement-breakpoint
CREATE INDEX `pf_invitation_emailidx_idx` ON `pf_invitation` (`email`) WHERE _deleted = 0;
--> statement-breakpoint
CREATE INDEX `pf_invitation_statusidx_idx` ON `pf_invitation` (`invitation_status`) WHERE _deleted = 0;
--> statement-breakpoint
CREATE UNIQUE INDEX `pf_invitation_pendingemailidx_idx` ON `pf_invitation` (`invitation_pending_email`) WHERE _deleted = 0;
--> statement-breakpoint
CREATE UNIQUE INDEX `pf_invitation_registrationtokenhashidx_idx` ON `pf_invitation` (`registration_token_hash`) WHERE _deleted = 0;
--> statement-breakpoint
CREATE INDEX `pf_registration_session_invitationidx_idx` ON `pf_registration_session` (`invitation_id`) WHERE _deleted = 0;
--> statement-breakpoint
CREATE UNIQUE INDEX `pf_registration_session_tokenhashidx_idx` ON `pf_registration_session` (`registration_session_token_hash`) WHERE _deleted = 0;
--> statement-breakpoint
CREATE INDEX `pf_registration_session_updated_at_id_idx` ON `pf_registration_session` (`updated_at`,`id`);
--> statement-breakpoint
CREATE UNIQUE INDEX `pf_delegation_ownernameidx_idx` ON `pf_delegation` (`owner_provider_user`,`active_delegation_name`) WHERE _deleted = 0;
--> statement-breakpoint
CREATE INDEX `pf_delegation_updated_at_id_idx` ON `pf_delegation` (`updated_at`,`id`);
--> statement-breakpoint
CREATE INDEX `pf_delegation_history_updated_at_id_idx` ON `pf_delegation_history` (`updated_at`,`id`);
--> statement-breakpoint
CREATE INDEX `pf_secret_generation_delegationidx_idx` ON `pf_secret_generation` (`delegation_id`) WHERE _deleted = 0;
--> statement-breakpoint
CREATE UNIQUE INDEX `pf_secret_generation_verifieridx_idx` ON `pf_secret_generation` (`secret_verifier`) WHERE _deleted = 0;
--> statement-breakpoint
CREATE INDEX `pf_secret_generation_updated_at_id_idx` ON `pf_secret_generation` (`updated_at`,`id`);
--> statement-breakpoint
CREATE INDEX `pf_calendar_period_orgunitidx_idx` ON `pf_calendar_period` (`org_unit_id`) WHERE _deleted = 0;
--> statement-breakpoint
CREATE UNIQUE INDEX `pf_not_started_job_job_id_ix_idx` ON `pf_not_started_job` (`queue`,`job_id`) WHERE _deleted = 0;
--> statement-breakpoint
CREATE INDEX `pf_not_started_job_updated_at_id_idx` ON `pf_not_started_job` (`updated_at`,`id`);
--> statement-breakpoint
CREATE INDEX `pf_process_execution_processstateidx_idx` ON `pf_process_execution` (`process_state_id`) WHERE _deleted = 0;
--> statement-breakpoint
CREATE UNIQUE INDEX `pf_process_visibility_scopeprocessidx_idx` ON `pf_process_visibility` (`replication_scope`,`process_id`) WHERE _deleted = 0;
--> statement-breakpoint
CREATE INDEX `pf_process_visibility_updated_at_id_idx` ON `pf_process_visibility` (`updated_at`,`id`);
--> statement-breakpoint
CREATE INDEX `pf_flow_targetidx_idx` ON `pf_flow` (`target_step`) WHERE _deleted = 0;
--> statement-breakpoint
CREATE INDEX `pf_process_state_processidx_idx` ON `pf_process_state` (`process_id`) WHERE _deleted = 0;
--> statement-breakpoint
CREATE INDEX `pf_step_processidx_idx` ON `pf_step` (`process_id`) WHERE _deleted = 0;
--> statement-breakpoint
CREATE INDEX `pf_to_do_executionidx_idx` ON `pf_to_do` (`process_execution_id`) WHERE _deleted = 0;
--> statement-breakpoint
CREATE INDEX `pf_queue_job_lifecycle_terminal_idx_idx` ON `pf_queue_job_lifecycle` (`terminal_at`) WHERE _deleted = 0;
--> statement-breakpoint
CREATE UNIQUE INDEX `pf_queue_job_lifecycle_job_id_ix_idx` ON `pf_queue_job_lifecycle` (`queue`,`job_id`) WHERE _deleted = 0;
--> statement-breakpoint
CREATE INDEX `pf_queue_job_lifecycle_updated_at_id_idx` ON `pf_queue_job_lifecycle` (`updated_at`,`id`);
--> statement-breakpoint
CREATE UNIQUE INDEX `pf_task_deadline_activationname_idx` ON `pf_task_deadline` (`owner_to_do`,`deadline_name`) WHERE _deleted = 0;
--> statement-breakpoint
CREATE INDEX `pf_task_deadline_updated_at_id_idx` ON `pf_task_deadline` (`updated_at`,`id`);
--> statement-breakpoint
CREATE INDEX `pf_audit_event_updated_at_id_idx` ON `pf_audit_event` (`updated_at`,`id`);
--> statement-breakpoint
CREATE INDEX `pf_audit_event_kind_actor_occurred_at_idx`
  ON `pf_audit_event` (`audit_kind`, json_extract(`audit_details`, '$.actorUserId'), `occurred_at`);
--> statement-breakpoint
CREATE INDEX `pf_provider_user_role_roleidx_idx` ON `pf_provider_user_role` (`role_id`) WHERE _deleted = 0;
--> statement-breakpoint
CREATE INDEX `pf_passkey_credential_active_user_idx`
  ON `pf_passkey_credential` (`user_id`) WHERE `_deleted` = 0;
--> statement-breakpoint
CREATE VIEW `pf_process_its_start_step` AS
  select
    id,
    (select pf_step.id from pf_step
    join pf_step_its_can_start_process on pf_step.id = pf_step_its_can_start_process.id
    where pf_step.process_id = pf_process.id
    and pf_step_its_can_start_process.can_start_process = 1
    and pf_step._deleted = false
    limit 1) as start_step
  from pf_process;
--> statement-breakpoint
CREATE VIEW `pf_step_its_can_start_process` AS
  select
    id,
    not exists (select 1 from pf_flow where pf_flow.target_step = pf_step.id and pf_flow._deleted = false) as can_start_process
  from pf_step;
--> statement-breakpoint
CREATE VIEW `pf_process_its_active_processes` AS
  select
    pf_process.id,
    count(distinct pf_to_do.id) as active_processes
  from pf_process
  left outer join pf_process_state on pf_process_state.process_id = pf_process.id and pf_process_state._deleted = false
  left outer join pf_process_execution on pf_process_execution.process_state_id = pf_process_state.id and pf_process_execution._deleted = false
  left outer join pf_to_do on pf_to_do.process_execution_id = pf_process_execution.id and pf_to_do._deleted = false
  group by
    pf_process.id;
--> statement-breakpoint
CREATE VIEW `pf_process_its_no_drafts` AS
  select
    id,
    not exists (select 1 from pf_process_execution
    join pf_process_state on pf_process_execution.process_state_id = pf_process_state.id and pf_process_state._deleted = false
    where pf_process_state.process_id = pf_process.id and pf_process_execution._deleted = false) as no_drafts
  from pf_process;
--> statement-breakpoint
CREATE VIEW `pf_process_state_its_is_draft` AS
  select
    id,
    not exists (select 1 from pf_process_execution where pf_process_execution.process_state_id = pf_process_state.id and pf_process_execution._deleted = false) as is_draft
  from pf_process_state;
--> statement-breakpoint
CREATE TRIGGER pf_org_unit_updated_at_trigger
AFTER UPDATE ON "pf_org_unit"
FOR EACH ROW
WHEN NEW.updated_at = OLD.updated_at
BEGIN
  UPDATE "pf_org_unit" SET updated_at = julianday('now') WHERE id = NEW.id;
END;
--> statement-breakpoint
CREATE TRIGGER pf_process_updated_at_trigger
AFTER UPDATE ON "pf_process"
FOR EACH ROW
WHEN NEW.updated_at = OLD.updated_at
BEGIN
  UPDATE "pf_process" SET updated_at = julianday('now') WHERE id = NEW.id;
END;
--> statement-breakpoint
CREATE TRIGGER pf_role_updated_at_trigger
AFTER UPDATE ON "pf_role"
FOR EACH ROW
WHEN NEW.updated_at = OLD.updated_at
BEGIN
  UPDATE "pf_role" SET updated_at = julianday('now') WHERE id = NEW.id;
END;
--> statement-breakpoint
CREATE TRIGGER pf_phase_updated_at_trigger
AFTER UPDATE ON "pf_phase"
FOR EACH ROW
WHEN NEW.updated_at = OLD.updated_at
BEGIN
  UPDATE "pf_phase" SET updated_at = julianday('now') WHERE id = NEW.id;
END;
--> statement-breakpoint
CREATE TRIGGER pf_role_responsibility_updated_at_trigger
AFTER UPDATE ON "pf_role_responsibility"
FOR EACH ROW
WHEN NEW.updated_at = OLD.updated_at
BEGIN
  UPDATE "pf_role_responsibility" SET updated_at = julianday('now') WHERE id = NEW.id;
END;
--> statement-breakpoint
CREATE TRIGGER pf_step_updated_at_trigger
AFTER UPDATE ON "pf_step"
FOR EACH ROW
WHEN NEW.updated_at = OLD.updated_at
BEGIN
  UPDATE "pf_step" SET updated_at = julianday('now') WHERE id = NEW.id;
END;
--> statement-breakpoint
CREATE TRIGGER pf_flow_updated_at_trigger
AFTER UPDATE ON "pf_flow"
FOR EACH ROW
WHEN NEW.updated_at = OLD.updated_at
BEGIN
  UPDATE "pf_flow" SET updated_at = julianday('now') WHERE id = NEW.id;
END;
--> statement-breakpoint
CREATE TRIGGER pf_process_execution_updated_at_trigger
AFTER UPDATE ON "pf_process_execution"
FOR EACH ROW
WHEN NEW.updated_at = OLD.updated_at
BEGIN
  UPDATE "pf_process_execution" SET updated_at = julianday('now') WHERE id = NEW.id;
END;
--> statement-breakpoint
CREATE TRIGGER pf_scheduled_flow_updated_at_trigger
AFTER UPDATE ON "pf_scheduled_flow"
FOR EACH ROW
WHEN NEW.updated_at = OLD.updated_at
BEGIN
  UPDATE "pf_scheduled_flow" SET updated_at = julianday('now') WHERE id = NEW.id;
END;
--> statement-breakpoint
CREATE TRIGGER pf_user_updated_at_trigger
AFTER UPDATE ON "pf_user"
FOR EACH ROW
WHEN NEW.updated_at = OLD.updated_at
BEGIN
  UPDATE "pf_user" SET updated_at = julianday('now') WHERE id = NEW.id;
END;
--> statement-breakpoint
CREATE TRIGGER pf_provider_user_updated_at_trigger
AFTER UPDATE ON "pf_provider_user"
FOR EACH ROW
WHEN NEW.updated_at = OLD.updated_at
BEGIN
  UPDATE "pf_provider_user" SET updated_at = julianday('now') WHERE id = NEW.id;
END;
--> statement-breakpoint
CREATE TRIGGER pf_provider_user_role_updated_at_trigger
AFTER UPDATE ON "pf_provider_user_role"
FOR EACH ROW
WHEN NEW.updated_at = OLD.updated_at
BEGIN
  UPDATE "pf_provider_user_role" SET updated_at = julianday('now') WHERE id = NEW.id;
END;
--> statement-breakpoint
CREATE TRIGGER pf_user_settings_updated_at_trigger
AFTER UPDATE ON "pf_user_settings"
FOR EACH ROW
WHEN NEW.updated_at = OLD.updated_at
BEGIN
  UPDATE "pf_user_settings" SET updated_at = julianday('now') WHERE id = NEW.id;
END;
--> statement-breakpoint
CREATE TRIGGER pf_permitted_role_updated_at_trigger
AFTER UPDATE ON "pf_permitted_role"
FOR EACH ROW
WHEN NEW.updated_at = OLD.updated_at
BEGIN
  UPDATE "pf_permitted_role" SET updated_at = julianday('now') WHERE id = NEW.id;
END;
--> statement-breakpoint
CREATE TRIGGER pf_permitted_client_role_updated_at_trigger
AFTER UPDATE ON "pf_permitted_client_role"
FOR EACH ROW
WHEN NEW.updated_at = OLD.updated_at
BEGIN
  UPDATE "pf_permitted_client_role" SET updated_at = julianday('now') WHERE id = NEW.id;
END;
--> statement-breakpoint
CREATE TRIGGER pf_invitation_updated_at_trigger
AFTER UPDATE ON "pf_invitation"
FOR EACH ROW
WHEN NEW.updated_at = OLD.updated_at
BEGIN
  UPDATE "pf_invitation" SET updated_at = julianday('now') WHERE id = NEW.id;
END;
--> statement-breakpoint
CREATE TRIGGER pf_invitation_role_updated_at_trigger
AFTER UPDATE ON "pf_invitation_role"
FOR EACH ROW
WHEN NEW.updated_at = OLD.updated_at
BEGIN
  UPDATE "pf_invitation_role" SET updated_at = julianday('now') WHERE id = NEW.id;
END;
--> statement-breakpoint
CREATE TRIGGER pf_oauth_storage_updated_at_trigger
AFTER UPDATE ON "pf_oauth_storage"
FOR EACH ROW
WHEN NEW.updated_at = OLD.updated_at
BEGIN
  UPDATE "pf_oauth_storage" SET updated_at = julianday('now') WHERE id = NEW.id;
END;
--> statement-breakpoint
CREATE TRIGGER pf_oauth_provider_updated_at_trigger
AFTER UPDATE ON "pf_oauth_provider"
FOR EACH ROW
WHEN NEW.updated_at = OLD.updated_at
BEGIN
  UPDATE "pf_oauth_provider" SET updated_at = julianday('now') WHERE id = NEW.id;
END;
--> statement-breakpoint
CREATE TRIGGER pf_oauth_client_updated_at_trigger
AFTER UPDATE ON "pf_oauth_client"
FOR EACH ROW
WHEN NEW.updated_at = OLD.updated_at
BEGIN
  UPDATE "pf_oauth_client" SET updated_at = julianday('now') WHERE id = NEW.id;
END;
--> statement-breakpoint
CREATE TRIGGER pf_job_queue_updated_at_trigger
AFTER UPDATE ON "pf_job_queue"
FOR EACH ROW
WHEN NEW.updated_at = OLD.updated_at
BEGIN
  UPDATE "pf_job_queue" SET updated_at = julianday('now') WHERE id = NEW.id;
END;
--> statement-breakpoint
CREATE TRIGGER pf_completed_job_updated_at_trigger
AFTER UPDATE ON "pf_completed_job"
FOR EACH ROW
WHEN NEW.updated_at = OLD.updated_at
BEGIN
  UPDATE "pf_completed_job" SET updated_at = julianday('now') WHERE id = NEW.id;
END;
--> statement-breakpoint
CREATE TRIGGER pf_weekly_schedule_updated_at_trigger
AFTER UPDATE ON "pf_weekly_schedule"
FOR EACH ROW
WHEN NEW.updated_at = OLD.updated_at
BEGIN
  UPDATE "pf_weekly_schedule" SET updated_at = julianday('now') WHERE id = NEW.id;
END;
--> statement-breakpoint
CREATE TRIGGER pf_calendar_period_updated_at_trigger
AFTER UPDATE ON "pf_calendar_period"
FOR EACH ROW
WHEN NEW.updated_at = OLD.updated_at
BEGIN
  UPDATE "pf_calendar_period" SET updated_at = julianday('now') WHERE id = NEW.id;
END;
--> statement-breakpoint
CREATE TRIGGER pf_date_exception_updated_at_trigger
AFTER UPDATE ON "pf_date_exception"
FOR EACH ROW
WHEN NEW.updated_at = OLD.updated_at
BEGIN
  UPDATE "pf_date_exception" SET updated_at = julianday('now') WHERE id = NEW.id;
END;
--> statement-breakpoint
CREATE TRIGGER pf_holiday_instance_updated_at_trigger
AFTER UPDATE ON "pf_holiday_instance"
FOR EACH ROW
WHEN NEW.updated_at = OLD.updated_at
BEGIN
  UPDATE "pf_holiday_instance" SET updated_at = julianday('now') WHERE id = NEW.id;
END;
--> statement-breakpoint
CREATE TRIGGER pf_document_store_updated_at_trigger
AFTER UPDATE ON "pf_document_store"
FOR EACH ROW
WHEN NEW.updated_at = OLD.updated_at
BEGIN
  UPDATE "pf_document_store" SET updated_at = julianday('now') WHERE id = NEW.id;
END;
--> statement-breakpoint
CREATE TRIGGER pf_file_updated_at_trigger
AFTER UPDATE ON "pf_file"
FOR EACH ROW
WHEN NEW.updated_at = OLD.updated_at
BEGIN
  UPDATE "pf_file" SET updated_at = julianday('now') WHERE id = NEW.id;
END;
--> statement-breakpoint
CREATE TRIGGER pf_step_document_store_updated_at_trigger
AFTER UPDATE ON "pf_step_document_store"
FOR EACH ROW
WHEN NEW.updated_at = OLD.updated_at
BEGIN
  UPDATE "pf_step_document_store" SET updated_at = julianday('now') WHERE id = NEW.id;
END;
--> statement-breakpoint
CREATE TRIGGER pf_external_participant_updated_at_trigger
AFTER UPDATE ON "pf_external_participant"
FOR EACH ROW
WHEN NEW.updated_at = OLD.updated_at
BEGIN
  UPDATE "pf_external_participant" SET updated_at = julianday('now') WHERE id = NEW.id;
END;
--> statement-breakpoint
CREATE TRIGGER pf_public_completion_invitation_attempt_updated_at_trigger
AFTER UPDATE ON "pf_public_completion_invitation_attempt"
FOR EACH ROW
WHEN NEW.updated_at = OLD.updated_at
BEGIN
  UPDATE "pf_public_completion_invitation_attempt" SET updated_at = julianday('now') WHERE id = NEW.id;
END;
--> statement-breakpoint
CREATE TRIGGER pf_process_state_updated_at_trigger
AFTER UPDATE ON "pf_process_state"
FOR EACH ROW
WHEN NEW.updated_at = OLD.updated_at
BEGIN
  UPDATE "pf_process_state" SET updated_at = julianday('now') WHERE id = NEW.id;
END;
--> statement-breakpoint
CREATE TRIGGER pf_to_do_updated_at_trigger
AFTER UPDATE ON "pf_to_do"
FOR EACH ROW
WHEN NEW.updated_at = OLD.updated_at
BEGIN
  UPDATE "pf_to_do" SET updated_at = julianday('now') WHERE id = NEW.id;
END;
--> statement-breakpoint
CREATE TRIGGER pf_passkey_credential_updated_at_trigger
AFTER UPDATE ON `pf_passkey_credential`
FOR EACH ROW
WHEN NEW.updated_at = OLD.updated_at
BEGIN
	UPDATE `pf_passkey_credential` SET updated_at = julianday('now') WHERE id = NEW.id;
END;
--> statement-breakpoint
CREATE TRIGGER pf_registration_session_updated_at_trigger
AFTER UPDATE ON "pf_registration_session"
FOR EACH ROW
WHEN NEW.updated_at = OLD.updated_at
BEGIN
  UPDATE "pf_registration_session" SET updated_at = julianday('now') WHERE id = NEW.id;
END;
--> statement-breakpoint
CREATE TRIGGER pf_delegation_updated_at_trigger
AFTER UPDATE ON "pf_delegation"
FOR EACH ROW
WHEN NEW.updated_at = OLD.updated_at
BEGIN
  UPDATE "pf_delegation" SET updated_at = julianday('now') WHERE id = NEW.id;
END;
--> statement-breakpoint
CREATE TRIGGER pf_secret_generation_updated_at_trigger
AFTER UPDATE ON "pf_secret_generation"
FOR EACH ROW
WHEN NEW.updated_at = OLD.updated_at
BEGIN
  UPDATE "pf_secret_generation" SET updated_at = julianday('now') WHERE id = NEW.id;
END;
--> statement-breakpoint
CREATE TRIGGER pf_delegation_history_updated_at_trigger
AFTER UPDATE ON "pf_delegation_history"
FOR EACH ROW
WHEN NEW.updated_at = OLD.updated_at
BEGIN
  UPDATE "pf_delegation_history" SET updated_at = julianday('now') WHERE id = NEW.id;
END;
--> statement-breakpoint
CREATE TRIGGER pf_secret_generation_ancestor_no_update
BEFORE UPDATE ON pf_secret_generation_ancestor
BEGIN
  SELECT RAISE(ABORT, 'Secret Generation ancestry is immutable');
END;
--> statement-breakpoint
CREATE TRIGGER pf_secret_generation_ancestor_no_delete
BEFORE DELETE ON pf_secret_generation_ancestor
BEGIN
  SELECT RAISE(ABORT, 'Secret Generation ancestry must be retained');
END;
--> statement-breakpoint
CREATE TRIGGER pf_secret_generation_ancestor_insert
AFTER INSERT ON pf_secret_generation
BEGIN
  INSERT INTO pf_secret_generation_ancestor (generation_id, ancestor_id)
    SELECT NEW.id, ancestor_id FROM pf_secret_generation_ancestor
    WHERE generation_id = NEW.parent_secret_generation;
  INSERT INTO pf_secret_generation_ancestor (generation_id, ancestor_id)
    VALUES (NEW.id, NEW.id);
END;
--> statement-breakpoint
CREATE TRIGGER pf_secret_generation_lineage_immutable
BEFORE UPDATE ON pf_secret_generation
WHEN NEW.id IS NOT OLD.id
  OR NEW.delegation_id IS NOT OLD.delegation_id
  OR NEW.parent_secret_generation IS NOT OLD.parent_secret_generation
BEGIN
  SELECT RAISE(ABORT, 'Secret Generation lineage is immutable');
END;
--> statement-breakpoint
CREATE TRIGGER pf_secret_generation_lineage_no_delete
BEFORE DELETE ON pf_secret_generation
BEGIN
  SELECT RAISE(ABORT, 'Secret Generation history must be retained');
END;
--> statement-breakpoint
CREATE TRIGGER pf_secret_generation_lineage_insert
BEFORE INSERT ON pf_secret_generation
BEGIN
  SELECT RAISE(ABORT, 'Secret Generation identity already exists')
  WHERE EXISTS (SELECT 1 FROM pf_secret_generation WHERE id = NEW.id);

  SELECT RAISE(ABORT, 'Invalid Secret Generation lineage')
  WHERE NEW.parent_secret_generation IS NOT NULL AND (
    NEW.parent_secret_generation = NEW.id
    OR NOT EXISTS (
      SELECT 1 FROM pf_secret_generation WHERE id = NEW.parent_secret_generation
    )
    OR NEW.secret_expires_at <= NEW.secret_issued_at
    OR EXISTS (
      SELECT 1 FROM pf_secret_generation_ancestor lineage
      JOIN pf_secret_generation a ON a.id = lineage.ancestor_id
      LEFT JOIN pf_delegation d ON d.id = a.delegation_id
      LEFT JOIN pf_provider_user p ON p.id = d.owner_provider_user
      LEFT JOIN pf_user u ON u.id = p.user_id
      WHERE lineage.generation_id = NEW.parent_secret_generation AND (
        a.id = NEW.id OR a.delegation_id = NEW.delegation_id
        OR a._deleted != 0 OR a.secret_revoked_at IS NOT NULL
        OR a.secret_issued_at > NEW.secret_issued_at
        OR a.secret_expires_at <= NEW.secret_issued_at
        OR a.secret_expires_at < NEW.secret_expires_at
        OR d.id IS NULL OR d._deleted != 0 OR d.secret_revoked_at IS NOT NULL
        OR p.id IS NULL OR p._deleted != 0 OR u.id IS NULL OR u._deleted != 0
        OR EXISTS (
          SELECT 1 FROM pf_delegation_history h
          WHERE h.secret_generation_id = a.id AND h.delegation_event = 'replaced'
        )
      )
    )
  );
END;
--> statement-breakpoint
CREATE TRIGGER pf_not_started_job_updated_at_trigger
AFTER UPDATE ON "pf_not_started_job"
FOR EACH ROW
WHEN NEW.updated_at = OLD.updated_at
BEGIN
  UPDATE "pf_not_started_job" SET updated_at = julianday('now') WHERE id = NEW.id;
END;
--> statement-breakpoint
CREATE TRIGGER pf_queue_job_lifecycle_updated_at_trigger
AFTER UPDATE ON "pf_queue_job_lifecycle"
FOR EACH ROW
WHEN NEW.updated_at = OLD.updated_at
BEGIN
  UPDATE "pf_queue_job_lifecycle" SET updated_at = julianday('now') WHERE id = NEW.id;
END;
