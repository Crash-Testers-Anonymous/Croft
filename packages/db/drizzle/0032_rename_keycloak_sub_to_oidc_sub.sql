ALTER TABLE "users" RENAME COLUMN "keycloak_sub" TO "oidc_sub";--> statement-breakpoint
ALTER TABLE "users" RENAME CONSTRAINT "users_keycloak_sub_unique" TO "users_oidc_sub_unique";
