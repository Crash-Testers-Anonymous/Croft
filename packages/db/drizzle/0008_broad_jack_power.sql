CREATE INDEX "action_steps_action_idx" ON "action_steps" USING btree ("action_id");--> statement-breakpoint
CREATE INDEX "redemption_log_item_idx" ON "redemption_log" USING btree ("item_id");--> statement-breakpoint
CREATE INDEX "redemption_store_items_linked_action_idx" ON "redemption_store_items" USING btree ("linked_action_id");--> statement-breakpoint
CREATE INDEX "scheduled_triggers_action_idx" ON "scheduled_triggers" USING btree ("action_id");--> statement-breakpoint
CREATE INDEX "song_requests_queued_created_idx" ON "song_requests" USING btree ("created_at") WHERE "song_requests"."status" = 'queued';--> statement-breakpoint
CREATE INDEX "triggers_action_idx" ON "triggers" USING btree ("action_id");--> statement-breakpoint
CREATE INDEX "twitch_rewards_linked_action_idx" ON "twitch_channel_point_rewards" USING btree ("linked_action_id");