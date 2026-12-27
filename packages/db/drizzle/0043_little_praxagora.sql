CREATE TABLE "chat_badge_grants" (
	"id" serial PRIMARY KEY NOT NULL,
	"badge_id" integer NOT NULL,
	"platform" varchar(32) NOT NULL,
	"username" varchar(255) NOT NULL
);
--> statement-breakpoint
CREATE TABLE "chat_badges" (
	"id" serial PRIMARY KEY NOT NULL,
	"name" varchar(40) NOT NULL,
	"symbol" varchar(16) DEFAULT 'star' NOT NULL,
	"colour" varchar(7) DEFAULT '#ff1493' NOT NULL,
	"image" varchar(255),
	CONSTRAINT "chat_badges_name_unique" UNIQUE("name")
);
--> statement-breakpoint
CREATE TABLE "chat_recent" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"platform" varchar(32) NOT NULL,
	"message_id" varchar(255),
	"user_id" varchar(255) NOT NULL,
	"username" varchar(255) NOT NULL,
	"display_name" varchar(255) NOT NULL,
	"content" text NOT NULL,
	"user_level" varchar(16) DEFAULT 'everyone' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "chat_removed" (
	"id" serial PRIMARY KEY NOT NULL,
	"platform" varchar(32) NOT NULL,
	"kind" varchar(8) NOT NULL,
	"ref" varchar(255) NOT NULL,
	"removed_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "highlight_state" (
	"id" integer PRIMARY KEY NOT NULL,
	"kind" varchar(16) NOT NULL,
	"platform" varchar(32) NOT NULL,
	"message_id" varchar(255),
	"user_id" varchar(255) NOT NULL,
	"display_name" varchar(255) NOT NULL,
	"content" text NOT NULL,
	"question_id" integer,
	"shown_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "obs_toy_restores" (
	"scene_name" varchar(255) NOT NULL,
	"source_name" varchar(255) NOT NULL,
	"transform" jsonb NOT NULL
);
--> statement-breakpoint
CREATE TABLE "pixel_canvas" (
	"x" integer NOT NULL,
	"y" integer NOT NULL,
	"colour" varchar(7) NOT NULL,
	"platform" varchar(32) NOT NULL,
	"user_id" varchar(255) NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "qna_questions" (
	"id" serial PRIMARY KEY NOT NULL,
	"platform" varchar(32) NOT NULL,
	"message_id" varchar(255),
	"user_id" varchar(255) NOT NULL,
	"username" varchar(255) NOT NULL,
	"display_name" varchar(255) NOT NULL,
	"content" text NOT NULL,
	"user_level" varchar(16) DEFAULT 'everyone' NOT NULL,
	"status" varchar(16) DEFAULT 'queued' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "chat_badge_grants" ADD CONSTRAINT "chat_badge_grants_badge_id_chat_badges_id_fk" FOREIGN KEY ("badge_id") REFERENCES "public"."chat_badges"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "chat_badge_grants_unique_idx" ON "chat_badge_grants" USING btree ("badge_id","platform","username");--> statement-breakpoint
CREATE INDEX "chat_recent_created_idx" ON "chat_recent" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX "chat_removed_ref_idx" ON "chat_removed" USING btree ("platform","kind","ref");--> statement-breakpoint
CREATE UNIQUE INDEX "obs_toy_restores_source_idx" ON "obs_toy_restores" USING btree ("scene_name","source_name");--> statement-breakpoint
CREATE UNIQUE INDEX "pixel_canvas_xy_idx" ON "pixel_canvas" USING btree ("x","y");--> statement-breakpoint
CREATE INDEX "qna_questions_status_idx" ON "qna_questions" USING btree ("status","created_at");--> statement-breakpoint
DO $$
DECLARE
  new_action_id INTEGER;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM actions WHERE lower(name) = '!highlight')
    AND NOT EXISTS (
      SELECT 1 FROM triggers t, jsonb_path_query(t.condition_tree, '$.** ? (@.field == "command")') c
      WHERE (c->>'kind' = 'keyword' AND lower(c->>'pattern') IN ('highlight', '!highlight'))
        -- the word inside a regex pattern; the pattern itself is never run here
        OR (c->>'kind' = 'regex' AND lower(c->>'pattern') ~ '(^|[^a-z])highlight([^a-z]|$)')
    ) THEN
    INSERT INTO actions (name, enabled) VALUES ('!highlight', false) RETURNING id INTO new_action_id;
    INSERT INTO triggers (action_id, trigger_type, condition_tree, cooldown_ms, cooldown_scope)
    VALUES (
      new_action_id,
      'event',
      jsonb_build_object(
        'kind', 'and',
        'children', jsonb_build_array(
          jsonb_build_object('kind', 'clause', 'clause', jsonb_build_object('kind', 'eventType', 'values', jsonb_build_array('chat.command'))),
          jsonb_build_object('kind', 'clause', 'clause', jsonb_build_object('kind', 'keyword', 'field', 'command', 'pattern', 'highlight')),
          jsonb_build_object('kind', 'clause', 'clause', jsonb_build_object('kind', 'userLevel', 'min', 'moderator'))
        )
      ),
      0,
      'global'
    );
    INSERT INTO action_steps (action_id, position, step_type, params)
    VALUES (new_action_id, 0, 'highlight.show', '{}'::jsonb);
  END IF;

  IF NOT EXISTS (SELECT 1 FROM actions WHERE lower(name) = '!ask')
    AND NOT EXISTS (
      SELECT 1 FROM triggers t, jsonb_path_query(t.condition_tree, '$.** ? (@.field == "command")') c
      WHERE (c->>'kind' = 'keyword' AND lower(c->>'pattern') IN ('ask', '!ask'))
        -- the word inside a regex pattern; the pattern itself is never run here
        OR (c->>'kind' = 'regex' AND lower(c->>'pattern') ~ '(^|[^a-z])ask([^a-z]|$)')
    ) THEN
    INSERT INTO actions (name, enabled) VALUES ('!ask', false) RETURNING id INTO new_action_id;
    INSERT INTO triggers (action_id, trigger_type, condition_tree, cooldown_ms, cooldown_scope)
    VALUES (
      new_action_id,
      'event',
      jsonb_build_object(
        'kind', 'and',
        'children', jsonb_build_array(
          jsonb_build_object('kind', 'clause', 'clause', jsonb_build_object('kind', 'eventType', 'values', jsonb_build_array('chat.command'))),
          jsonb_build_object('kind', 'clause', 'clause', jsonb_build_object('kind', 'keyword', 'field', 'command', 'pattern', 'ask'))
        )
      ),
      30000,
      'per-user'
    );
    INSERT INTO action_steps (action_id, position, step_type, params)
    VALUES (new_action_id, 0, 'qna.ask', '{}'::jsonb);
  END IF;

  IF NOT EXISTS (SELECT 1 FROM actions WHERE lower(name) = '!pixel')
    AND NOT EXISTS (
      SELECT 1 FROM triggers t, jsonb_path_query(t.condition_tree, '$.** ? (@.field == "command")') c
      WHERE (c->>'kind' = 'keyword' AND lower(c->>'pattern') IN ('pixel', '!pixel'))
        -- the word inside a regex pattern; the pattern itself is never run here
        OR (c->>'kind' = 'regex' AND lower(c->>'pattern') ~ '(^|[^a-z])pixel([^a-z]|$)')
    ) THEN
    INSERT INTO actions (name, enabled) VALUES ('!pixel', false) RETURNING id INTO new_action_id;
    INSERT INTO triggers (action_id, trigger_type, condition_tree, cooldown_ms, cooldown_scope)
    VALUES (
      new_action_id,
      'event',
      jsonb_build_object(
        'kind', 'and',
        'children', jsonb_build_array(
          jsonb_build_object('kind', 'clause', 'clause', jsonb_build_object('kind', 'eventType', 'values', jsonb_build_array('chat.command'))),
          jsonb_build_object('kind', 'clause', 'clause', jsonb_build_object('kind', 'keyword', 'field', 'command', 'pattern', 'pixel'))
        )
      ),
      5000,
      'per-user'
    );
    INSERT INTO action_steps (action_id, position, step_type, params)
    VALUES (new_action_id, 0, 'pixel.paint', '{}'::jsonb);
  END IF;
END $$;
