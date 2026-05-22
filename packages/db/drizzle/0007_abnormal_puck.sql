ALTER TABLE "users" ADD COLUMN "twitch_user_id" varchar(255);--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "youtube_user_id" varchar(255);--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "keycloak_sub" varchar(255);--> statement-breakpoint
ALTER TABLE "users" ADD CONSTRAINT "users_twitch_user_id_unique" UNIQUE("twitch_user_id");--> statement-breakpoint
ALTER TABLE "users" ADD CONSTRAINT "users_youtube_user_id_unique" UNIQUE("youtube_user_id");--> statement-breakpoint
ALTER TABLE "users" ADD CONSTRAINT "users_keycloak_sub_unique" UNIQUE("keycloak_sub");