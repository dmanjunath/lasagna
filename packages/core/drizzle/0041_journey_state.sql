CREATE TABLE "journey_state" (
	"tenant_id" uuid PRIMARY KEY NOT NULL,
	"marks" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"invest_rate_pct" integer,
	"invest_rate_fingerprint" varchar(64),
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "journey_state" ADD CONSTRAINT "journey_state_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;