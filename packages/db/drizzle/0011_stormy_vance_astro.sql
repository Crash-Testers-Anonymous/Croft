CREATE TABLE "quotes" (
	"id" serial PRIMARY KEY NOT NULL,
	"text" text NOT NULL,
	"added_by" varchar(255),
	"added_at" timestamp DEFAULT now() NOT NULL
);
