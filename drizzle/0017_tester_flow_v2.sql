-- Tester flow v2 (candidate 2026-12-08, contract src/lib/contracts/tester.ts):
-- each tape value is read once (the second reading may be NULL) and the
-- conditions page is gone (surface and lighting may be NULL). Only relaxes
-- NOT NULL on four columns of tester_shots: rows already stored are kept as
-- they are, and code from before this change still writes every column.
-- Run it BEFORE deploying the flow v2 page (Kirby runs production migrations).
ALTER TABLE "tester_shots" ALTER COLUMN "hand_length_a2" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "tester_shots" ALTER COLUMN "palm_width_a2" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "tester_shots" ALTER COLUMN "surface" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "tester_shots" ALTER COLUMN "lighting" DROP NOT NULL;