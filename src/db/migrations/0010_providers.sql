CREATE TABLE "providers" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "providers_name_unique" UNIQUE("name")
);
--> statement-breakpoint
INSERT INTO "providers" ("name", "sort_order") VALUES ('A2', 1), ('Kinsta', 2), ('路可', 3) ON CONFLICT ("name") DO NOTHING;--> statement-breakpoint
UPDATE "services" SET "provider" = 'A2' WHERE lower(trim("provider")) = 'a2' AND "provider" <> 'A2';--> statement-breakpoint
UPDATE "services" SET "provider" = 'Kinsta' WHERE lower(trim("provider")) = 'kinsta' AND "provider" <> 'Kinsta';--> statement-breakpoint
UPDATE "services" SET "provider" = '路可' WHERE trim("provider") = '路可' AND "provider" <> '路可';
