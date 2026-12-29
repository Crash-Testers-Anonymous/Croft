-- Keep the most recently changed row of an account that was saved twice.
DELETE FROM "platform_accounts" AS a USING "platform_accounts" AS b WHERE b."platform" = a."platform" AND b."role" = a."role" AND (b."updated_at", b."id") > (a."updated_at", a."id");--> statement-breakpoint
CREATE UNIQUE INDEX "platform_accounts_platform_role_idx" ON "platform_accounts" USING btree ("platform","role");