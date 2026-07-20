ALTER TABLE "users" ADD COLUMN "role" varchar(16) DEFAULT 'noaccess' NOT NULL;
--> statement-breakpoint
-- Backfill: whoever was the pre-existing single account under the old single-owner invariant
-- becomes the 'owner' now that roles exist, rather than silently defaulting to 'noaccess' and
-- locking themselves out of their own install on upgrade. Oldest account by id — matches every
-- pre-existing auth path's own `db().select().from(schema.users).limit(1)` "the owner" lookup.
UPDATE "users" SET "role" = 'owner' WHERE "id" = (SELECT "id" FROM "users" ORDER BY "id" ASC LIMIT 1);
--> statement-breakpoint
-- At most one 'owner' row, enforced at the DB level (not just app logic) — see
-- packages/dashboard/lib/authz.ts and users-actions.ts for the app-level guard against demoting
-- the sole remaining owner, which this index backstops rather than replaces.
CREATE UNIQUE INDEX IF NOT EXISTS "users_single_owner_idx" ON "users" (("role" = 'owner')) WHERE "role" = 'owner';
