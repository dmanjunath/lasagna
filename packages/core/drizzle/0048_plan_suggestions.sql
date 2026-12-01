CREATE TABLE "plan_observations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"type" varchar(32) NOT NULL,
	"text" text NOT NULL,
	"refs" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"plan_id" uuid,
	"version" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "plan_suggestion_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"suggestion_id" uuid NOT NULL,
	"tenant_id" uuid NOT NULL,
	"entity_id" uuid NOT NULL,
	"old_value" jsonb,
	"status" varchar(10) NOT NULL,
	"dedupe_key" varchar(64) NOT NULL,
	"decided_at" timestamp with time zone,
	"decided_by" uuid
);
--> statement-breakpoint
CREATE TABLE "plan_suggestions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"entity" varchar(20) NOT NULL,
	"field" varchar(40) NOT NULL,
	"new_value" jsonb NOT NULL,
	"bulk_filter" jsonb,
	"reason" text NOT NULL,
	"evidence" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"source_plan_id" uuid,
	"source_version" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "plan_observations" ADD CONSTRAINT "plan_observations_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "plan_observations" ADD CONSTRAINT "plan_observations_plan_id_financial_plans_id_fk" FOREIGN KEY ("plan_id") REFERENCES "public"."financial_plans"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "plan_suggestion_items" ADD CONSTRAINT "plan_suggestion_items_suggestion_id_plan_suggestions_id_fk" FOREIGN KEY ("suggestion_id") REFERENCES "public"."plan_suggestions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "plan_suggestion_items" ADD CONSTRAINT "plan_suggestion_items_decided_by_users_id_fk" FOREIGN KEY ("decided_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "plan_suggestions" ADD CONSTRAINT "plan_suggestions_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "plan_suggestions" ADD CONSTRAINT "plan_suggestions_source_plan_id_financial_plans_id_fk" FOREIGN KEY ("source_plan_id") REFERENCES "public"."financial_plans"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "plan_observations_type_created" ON "plan_observations" USING btree ("type","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "plan_suggestion_items_tenant_dedupe" ON "plan_suggestion_items" USING btree ("tenant_id","dedupe_key");--> statement-breakpoint
CREATE INDEX "plan_suggestion_items_tenant_status" ON "plan_suggestion_items" USING btree ("tenant_id","status");