ALTER TABLE "loyalty_points" ALTER COLUMN "balance" SET DATA TYPE bigint;--> statement-breakpoint
ALTER TABLE "loyalty_points" ALTER COLUMN "balance" SET DEFAULT 0;--> statement-breakpoint
-- `bigserial` implicitly created and owned this sequence; changing the column away from it doesn't
-- drop it automatically, so it would otherwise sit around unused forever.
DROP SEQUENCE IF EXISTS "loyalty_points_balance_seq";