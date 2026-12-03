CREATE TABLE "providers" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "providers_name_unique" UNIQUE("name")
);
--> statement-breakpoint
INSERT INTO "providers" ("name", "sort_order") VALUES ('A2', 1), ('Kinsta', 2), ('路可', 3), ('Gandi', 4), ('GoDaddy', 5), ('Cloudflare', 6), ('HiNet', 7), ('精立', 8) ON CONFLICT ("name") DO NOTHING;--> statement-breakpoint
UPDATE "services" SET "provider" = 'A2' WHERE lower(trim("provider")) = 'a2' AND "provider" <> 'A2';--> statement-breakpoint
UPDATE "services" SET "provider" = 'Kinsta' WHERE lower(trim("provider")) = 'kinsta' AND "provider" <> 'Kinsta';--> statement-breakpoint
UPDATE "services" SET "provider" = '路可' WHERE trim("provider") = '路可' AND "provider" <> '路可';--> statement-breakpoint
UPDATE "services" SET "provider" = 'Gandi' WHERE lower(trim("provider")) = 'gandi' AND "provider" <> 'Gandi';--> statement-breakpoint
UPDATE "services" SET "provider" = 'GoDaddy' WHERE lower(trim("provider")) = 'godaddy' AND "provider" <> 'GoDaddy';--> statement-breakpoint
UPDATE "services" SET "provider" = 'Cloudflare' WHERE lower(trim("provider")) = 'cloudflare' AND "provider" <> 'Cloudflare';--> statement-breakpoint
UPDATE "services" SET "provider" = 'HiNet' WHERE lower(trim("provider")) = 'hinet' AND "provider" <> 'HiNet';--> statement-breakpoint
UPDATE "services" SET "provider" = '精立' WHERE trim("provider") = '精立' AND "provider" <> '精立';
