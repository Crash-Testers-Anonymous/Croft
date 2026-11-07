DROP INDEX "scheduled_triggers_action_idx";--> statement-breakpoint
DELETE FROM "scheduled_triggers" AS s USING "scheduled_triggers" AS newer WHERE newer."action_id" = s."action_id" AND newer."id" > s."id";--> statement-breakpoint
CREATE UNIQUE INDEX "scheduled_triggers_action_idx" ON "scheduled_triggers" USING btree ("action_id");
