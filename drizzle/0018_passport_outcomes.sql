-- Passport outcomes (candidate, 未拍板 2026-12-15; Kirby 2026-12-14 (a)): one
-- NEW table, no change to any existing table. What a signed-in person reported
-- about a mouse through their AI assistant (`report_outcome`), tied to the
-- account and to the scan it read; cascades with both. NOT applied to any
-- database yet: run `npm run db:migrate` BEFORE deploying the code that writes
-- it (Kirby runs production migrations). Code deployed first still answers:
-- the tool says saving is not available yet, and the account page hides the
-- section.
CREATE TABLE "passport_outcomes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" text NOT NULL,
	"scan_id" uuid NOT NULL,
	"mouse_id" uuid NOT NULL,
	"outcome" text NOT NULL,
	"comfort" smallint,
	"grip" "grip_style",
	"note" text,
	"source" text DEFAULT 'connector' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "passport_outcomes_outcome_length" CHECK (char_length("passport_outcomes"."outcome") BETWEEN 1 AND 40),
	CONSTRAINT "passport_outcomes_comfort_range" CHECK ("passport_outcomes"."comfort" IS NULL OR "passport_outcomes"."comfort" BETWEEN 1 AND 5),
	CONSTRAINT "passport_outcomes_note_length" CHECK ("passport_outcomes"."note" IS NULL OR char_length("passport_outcomes"."note") BETWEEN 1 AND 500),
	CONSTRAINT "passport_outcomes_source_length" CHECK (char_length("passport_outcomes"."source") BETWEEN 1 AND 40)
);
--> statement-breakpoint
ALTER TABLE "passport_outcomes" ADD CONSTRAINT "passport_outcomes_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "passport_outcomes" ADD CONSTRAINT "passport_outcomes_scan_id_scans_id_fk" FOREIGN KEY ("scan_id") REFERENCES "public"."scans"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "passport_outcomes" ADD CONSTRAINT "passport_outcomes_mouse_id_mice_id_fk" FOREIGN KEY ("mouse_id") REFERENCES "public"."mice"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "passport_outcomes_user_id_idx" ON "passport_outcomes" USING btree ("user_id","created_at");--> statement-breakpoint
CREATE INDEX "passport_outcomes_scan_id_idx" ON "passport_outcomes" USING btree ("scan_id");