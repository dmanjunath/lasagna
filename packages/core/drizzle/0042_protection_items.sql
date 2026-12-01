CREATE TABLE "protection_items" (
	"tenant_id" uuid NOT NULL,
	"item_key" varchar(64) NOT NULL,
	"done_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "protection_items_tenant_id_item_key_pk" PRIMARY KEY("tenant_id","item_key")
);
--> statement-breakpoint
ALTER TABLE "protection_items" ADD CONSTRAINT "protection_items_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;