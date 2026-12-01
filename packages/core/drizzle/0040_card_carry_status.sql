ALTER TABLE "accounts" ADD COLUMN "carry_status" varchar(20);--> statement-breakpoint
ALTER TABLE "accounts" ADD COLUMN "carry_reason" text;--> statement-breakpoint
ALTER TABLE "accounts" ADD COLUMN "carry_checked_at" timestamp with time zone;