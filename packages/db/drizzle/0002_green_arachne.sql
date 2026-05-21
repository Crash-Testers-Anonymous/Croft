CREATE TABLE IF NOT EXISTS "youtube_timed_bans" (
	"id" serial PRIMARY KEY NOT NULL,
	"live_chat_id" varchar(255) NOT NULL,
	"ban_id" varchar(255) NOT NULL,
	"banned_user_id" varchar(255) NOT NULL,
	"banned_username" varchar(255),
	"expires_at" timestamp NOT NULL,
	"lifted_at" timestamp,
	"created_at" timestamp DEFAULT now() NOT NULL
);
