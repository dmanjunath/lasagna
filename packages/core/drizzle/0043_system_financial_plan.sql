CREATE TYPE "public"."financial_plan_kind" AS ENUM('retirement', 'financial');--> statement-breakpoint
ALTER TABLE "financial_plans" ADD COLUMN "kind" "financial_plan_kind" DEFAULT 'retirement' NOT NULL;--> statement-breakpoint
ALTER TABLE "financial_plans" ADD COLUMN "is_system" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "financial_plans" ADD COLUMN "scenario" text;--> statement-breakpoint
ALTER TABLE "financial_profiles" ADD COLUMN "financial_plan_attempted_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "financial_profiles" ADD COLUMN "financial_plan_failures" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "financial_plans_one_system_per_tenant" ON "financial_plans" USING btree ("tenant_id") WHERE "is_system" AND "kind" = 'financial';