CREATE TABLE "suggestion_runs" (
	"tenant_id" uuid PRIMARY KEY NOT NULL,
	"claimed_at" timestamp with time zone,
	"last_run_at" timestamp with time zone,
	"last_success_at" timestamp with time zone,
	"failures" integer DEFAULT 0 NOT NULL,
	"last_cost_usd" real,
	"data_key" varchar(64)
);
--> statement-breakpoint
ALTER TABLE "financial_profiles" ADD COLUMN "suggestion_auto_apply" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "holdings" ADD COLUMN "asset_class" varchar(40);--> statement-breakpoint
ALTER TABLE "plan_suggestion_items" ADD COLUMN "decided_via" varchar(10);--> statement-breakpoint
ALTER TABLE "plan_suggestions" ADD COLUMN "source" varchar(10) DEFAULT 'plan' NOT NULL;--> statement-breakpoint
ALTER TABLE "plan_suggestions" ADD COLUMN "kind" varchar(40);--> statement-breakpoint
ALTER TABLE "plan_suggestions" ADD COLUMN "confidence" real;--> statement-breakpoint
ALTER TABLE "plan_suggestions" ADD COLUMN "rule" jsonb;--> statement-breakpoint
ALTER TABLE "suggestion_runs" ADD CONSTRAINT "suggestion_runs_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;