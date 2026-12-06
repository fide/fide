ALTER TABLE "relay_environment_links" ADD COLUMN "owner_user_id" varchar(191);--> statement-breakpoint
ALTER TABLE "relay_environment_links" ADD COLUMN "fide_server" boolean DEFAULT false NOT NULL;