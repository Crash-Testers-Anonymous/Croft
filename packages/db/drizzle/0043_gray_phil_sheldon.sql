CREATE TABLE "ad_breaks" (
	"id" serial PRIMARY KEY NOT NULL,
	"started_at" timestamp with time zone NOT NULL,
	"ends_at" timestamp with time zone NOT NULL,
	"duration_seconds" integer NOT NULL,
	"automatic" boolean DEFAULT false NOT NULL,
	"ended_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "feature_settings" (
	"feature" varchar(64) PRIMARY KEY NOT NULL,
	"settings" jsonb NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "known_accounts" (
	"platform" varchar(32) NOT NULL,
	"user_id" varchar(255) NOT NULL,
	"first_seen_at" timestamp with time zone NOT NULL,
	"privileged" boolean DEFAULT false NOT NULL
);
--> statement-breakpoint
CREATE TABLE "panic_accounts" (
	"id" serial PRIMARY KEY NOT NULL,
	"panic_id" integer NOT NULL,
	"platform" varchar(32) NOT NULL,
	"user_id" varchar(255) NOT NULL,
	"username" varchar(255) NOT NULL,
	"reason" varchar(32) NOT NULL,
	"removed_at" timestamp with time zone,
	"removal" varchar(8),
	"pending" varchar(8),
	"error" text
);
--> statement-breakpoint
CREATE TABLE "panics" (
	"id" serial PRIMARY KEY NOT NULL,
	"reason" varchar(255) NOT NULL,
	"snapshot" jsonb NOT NULL,
	"warnings" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"ended_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "raid_votes" (
	"id" serial PRIMARY KEY NOT NULL,
	"raid_id" integer NOT NULL,
	"platform" varchar(32) NOT NULL,
	"user_id" varchar(255) NOT NULL,
	"choice" integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE "raids" (
	"id" serial PRIMARY KEY NOT NULL,
	"status" varchar(16) NOT NULL,
	"candidates" jsonb NOT NULL,
	"target_login" varchar(64),
	"ends_at" timestamp with time zone,
	"error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "temp_vips" (
	"id" serial PRIMARY KEY NOT NULL,
	"user_id" varchar(255) NOT NULL,
	"username" varchar(255) NOT NULL,
	"status" varchar(16) NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"refund" jsonb,
	"last_error" text,
	"granted_at" timestamp with time zone DEFAULT now() NOT NULL,
	"ended_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "panic_accounts" ADD CONSTRAINT "panic_accounts_panic_id_panics_id_fk" FOREIGN KEY ("panic_id") REFERENCES "public"."panics"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "raid_votes" ADD CONSTRAINT "raid_votes_raid_id_raids_id_fk" FOREIGN KEY ("raid_id") REFERENCES "public"."raids"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "known_accounts_user_idx" ON "known_accounts" USING btree ("platform","user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "panic_accounts_user_idx" ON "panic_accounts" USING btree ("panic_id","platform","user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "panics_one_active_idx" ON "panics" USING btree ((ended_at IS NULL)) WHERE ended_at IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "raid_votes_voter_idx" ON "raid_votes" USING btree ("raid_id","platform","user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "raids_one_voting_idx" ON "raids" USING btree ("status") WHERE status = 'voting';--> statement-breakpoint
CREATE UNIQUE INDEX "temp_vips_one_open_idx" ON "temp_vips" USING btree ("user_id") WHERE status IN ('pending', 'active');--> statement-breakpoint
-- Starter command for raid out: !pick does nothing unless a raid vote is open. (Command keywords
-- match by substring, so a name containing "raid" or "vote" would also run !raid or !vote.)
-- All three arrive switched off.
DO $$
DECLARE
  new_action_id INTEGER;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM actions WHERE name = '!pick') THEN
    INSERT INTO actions (name, enabled) VALUES ('!pick', false) RETURNING id INTO new_action_id;
    INSERT INTO triggers (action_id, trigger_type, condition_tree, cooldown_ms, cooldown_scope)
    VALUES (new_action_id, 'event', '{"kind":"and","children":[{"kind":"clause","clause":{"kind":"eventType","values":["chat.command"]}},{"kind":"clause","clause":{"kind":"keyword","field":"command","pattern":"pick"}}]}'::jsonb, 0, 'global');
    INSERT INTO action_steps (action_id, position, step_type, params) VALUES (new_action_id, 0, 'raidout.vote', '{}'::jsonb);
  END IF;

  -- Moderators only; "!panic off" undoes it.
  IF NOT EXISTS (SELECT 1 FROM actions WHERE name = '!panic') THEN
    INSERT INTO actions (name, enabled) VALUES ('!panic', false) RETURNING id INTO new_action_id;
    INSERT INTO triggers (action_id, trigger_type, condition_tree, cooldown_ms, cooldown_scope)
    VALUES (new_action_id, 'event', '{"kind":"and","children":[{"kind":"clause","clause":{"kind":"eventType","values":["chat.command"]}},{"kind":"clause","clause":{"kind":"keyword","field":"command","pattern":"panic"}},{"kind":"clause","clause":{"kind":"userLevel","min":"moderator"}}]}'::jsonb, 5000, 'global');
    INSERT INTO action_steps (action_id, position, step_type, params) VALUES (new_action_id, 0, 'panic.command', '{}'::jsonb);
  END IF;

  -- Says nothing until temporary VIP is switched on.
  IF NOT EXISTS (SELECT 1 FROM actions WHERE name = '!checkvip') THEN
    INSERT INTO actions (name, enabled) VALUES ('!checkvip', false) RETURNING id INTO new_action_id;
    INSERT INTO triggers (action_id, trigger_type, condition_tree, cooldown_ms, cooldown_scope)
    VALUES (new_action_id, 'event', '{"kind":"and","children":[{"kind":"clause","clause":{"kind":"eventType","values":["chat.command"]}},{"kind":"clause","clause":{"kind":"keyword","field":"command","pattern":"checkvip"}}]}'::jsonb, 10000, 'per-user');
    INSERT INTO action_steps (action_id, position, step_type, params) VALUES (new_action_id, 0, 'vip.check', '{}'::jsonb);
  END IF;
END $$;
