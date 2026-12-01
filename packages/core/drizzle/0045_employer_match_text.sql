CREATE TYPE "public"."employer_match_source" AS ENUM('model', 'user');--> statement-breakpoint
ALTER TABLE "user_profiles" ADD COLUMN "has_workplace_plan" boolean;--> statement-breakpoint
ALTER TABLE "user_profiles" ADD COLUMN "employer_match_text" text;--> statement-breakpoint
ALTER TABLE "user_profiles" ADD COLUMN "employer_match_rate_pct" numeric(5, 2);--> statement-breakpoint
ALTER TABLE "user_profiles" ADD COLUMN "employer_match_limit_pct" numeric(5, 2);--> statement-breakpoint
ALTER TABLE "user_profiles" ADD COLUMN "employer_match_source" "employer_match_source";--> statement-breakpoint
ALTER TABLE "user_profiles" ADD COLUMN "employer_match_read_at" timestamp with time zone;--> statement-breakpoint
-- Backfill from the single match % (spec §11): a match is rate 100 up to it, 0 is a plan that matches nothing.
-- No source: the split is ours, not numbers the user set, so words they write later are read over it.
UPDATE "user_profiles" SET "has_workplace_plan" = true, "employer_match_rate_pct" = 100, "employer_match_limit_pct" = "employer_match_percent" WHERE "employer_match_percent" > 0 AND "employer_match_percent" <= 100;--> statement-breakpoint
-- Over 100% of pay is no limit at all: a plan, numbers left unknown.
UPDATE "user_profiles" SET "has_workplace_plan" = true WHERE "employer_match_percent" > 100;--> statement-breakpoint
-- And the old column follows the unknown numbers, as the server keeps it (rate x limit / 100).
UPDATE "user_profiles" SET "employer_match_percent" = NULL WHERE "employer_match_percent" > 100;--> statement-breakpoint
UPDATE "user_profiles" SET "has_workplace_plan" = true, "employer_match_rate_pct" = 0 WHERE "employer_match_percent" = 0;--> statement-breakpoint
-- Only a plan has a contribution (slice 4b already reads this as Yes on resume).
UPDATE "user_profiles" SET "has_workplace_plan" = true WHERE "employer_match_percent" IS NULL AND "workplace_contribution_percent" IS NOT NULL;
