-- Fixes fallout from a latent bug in repo.ts's setVariable (see its updated doc comment):
-- Postgres unique indexes treat every NULL as distinct, so a global-scope variable row
-- (user_id IS NULL) never conflicted with itself on `.onConflictDoUpdate`, so toggling one
-- (e.g. alerts_enabled via !alerts) inserted a new duplicate row on every write instead of
-- updating in place. setVariable itself is now update-then-insert instead, which doesn't rely
-- on that constraint — this just cleans up any duplicates that bug already left behind, keeping
-- only the most recently updated row per (scope, key) among global-scope rows.
DELETE FROM variables v
USING variables v2
WHERE v.scope = v2.scope
  AND v.key = v2.key
  AND v.user_id IS NULL
  AND v2.user_id IS NULL
  AND (v.updated_at, v.id) < (v2.updated_at, v2.id);
