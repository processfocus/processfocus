CREATE TABLE "pf_trigger_start_attempt" (
	"id" varchar(41) PRIMARY KEY,
	"attempt_details" jsonb NOT NULL,
	"attempt_revision" integer NOT NULL,
	"next_attempt_at" timestamp without time zone,
	"created_at" timestamp without time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp without time zone DEFAULT now() NOT NULL,
	"created_by" text DEFAULT 'SYSTEM' NOT NULL,
	"updated_by" text DEFAULT 'SYSTEM' NOT NULL,
	"_deleted" boolean DEFAULT false NOT NULL
);
--> statement-breakpoint
CREATE INDEX "pf_trigger_start_attempt_due_idx_idx" ON "pf_trigger_start_attempt" ("next_attempt_at") WHERE _deleted = false;--> statement-breakpoint
CREATE INDEX "pf_trigger_start_attempt_updated_at_id_idx" ON "pf_trigger_start_attempt" ("updated_at","id");