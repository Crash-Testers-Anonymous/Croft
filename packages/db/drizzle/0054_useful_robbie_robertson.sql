CREATE TABLE "pokeball_sets" (
	"id" serial PRIMARY KEY NOT NULL,
	"name" varchar(64) NOT NULL,
	"party" jsonb NOT NULL,
	CONSTRAINT "pokeball_sets_name_unique" UNIQUE("name")
);
