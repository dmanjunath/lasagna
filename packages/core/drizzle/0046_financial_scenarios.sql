CREATE TYPE "public"."plan_version_status" AS ENUM('writing', 'ready', 'failed');--> statement-breakpoint
CREATE TYPE "public"."scenario_source" AS ENUM('system', 'user');--> statement-breakpoint
CREATE TABLE "plan_versions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"plan_id" uuid NOT NULL,
	"tenant_id" uuid NOT NULL,
	"version" integer NOT NULL,
	"status" "plan_version_status" DEFAULT 'ready' NOT NULL,
	"document" jsonb,
	"reason" varchar(20) NOT NULL,
	"feedback" text,
	"changes" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"base_plan_id" uuid,
	"base_version" integer,
	"error" text,
	"started_at" timestamp with time zone,
	"written_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "financial_plans" ADD COLUMN "source" "scenario_source" DEFAULT 'user' NOT NULL;--> statement-breakpoint
ALTER TABLE "financial_plans" ADD COLUMN "forked_from_plan_id" uuid;--> statement-breakpoint
ALTER TABLE "financial_plans" ADD COLUMN "forked_from_version" integer;--> statement-breakpoint
ALTER TABLE "plan_versions" ADD CONSTRAINT "plan_versions_plan_id_financial_plans_id_fk" FOREIGN KEY ("plan_id") REFERENCES "public"."financial_plans"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "plan_versions" ADD CONSTRAINT "plan_versions_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "plan_versions_plan_version" ON "plan_versions" USING btree ("plan_id","version");--> statement-breakpoint
CREATE UNIQUE INDEX "plan_versions_one_writing" ON "plan_versions" USING btree ("plan_id") WHERE "status" = 'writing';--> statement-breakpoint
CREATE INDEX "plan_versions_tenant_idx" ON "plan_versions" USING btree ("tenant_id");--> statement-breakpoint
ALTER TABLE "financial_plans" ADD CONSTRAINT "financial_plans_forked_from_plan_id_financial_plans_id_fk" FOREIGN KEY ("forked_from_plan_id") REFERENCES "public"."financial_plans"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
-- Every row's scenario identity (spec §12): the system plan is the Default, everything else a user scenario.
UPDATE "financial_plans" SET "source" = 'system', "title" = 'Default scenario' WHERE "is_system";--> statement-breakpoint
-- A malformed document must not stop the migration: it becomes a version with a null part.
CREATE FUNCTION "lasagna_try_jsonb"(t text) RETURNS jsonb LANGUAGE plpgsql IMMUTABLE AS $$
BEGIN
  RETURN t::jsonb;
EXCEPTION WHEN others THEN
  RETURN NULL;
END
$$;--> statement-breakpoint
-- Version 1 of every scenario is its document as it stands. The Default's document is the monthly part.
-- A report's is kept whole under legacy, which the read model maps (api lib/scenario.ts documentParts).
INSERT INTO "plan_versions" ("plan_id", "tenant_id", "version", "status", "document", "reason", "written_at")
SELECT p."id", p."tenant_id", 1, 'ready',
  CASE WHEN p."is_system"
    THEN jsonb_build_object('schema', 2, 'monthly', "lasagna_try_jsonb"(p."document"), 'retirement', NULL)
    ELSE jsonb_build_object('schema', 2, 'monthly', NULL, 'retirement', NULL, 'legacy', "lasagna_try_jsonb"(p."document"))
  END,
  'migrated', p."updated_at"
FROM "financial_plans" p;--> statement-breakpoint
DROP FUNCTION "lasagna_try_jsonb"(text);
