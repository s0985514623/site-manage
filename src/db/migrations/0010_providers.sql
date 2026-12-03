CREATE TABLE "providers" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"service_types" "service_type"[] DEFAULT '{}' NOT NULL,
	"locked" boolean DEFAULT false NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "providers_name_unique" UNIQUE("name")
);
--> statement-breakpoint
INSERT INTO "providers" ("name", "service_types", "locked", "sort_order") VALUES
	('A2', '{hosting}', true, 1),
	('Kinsta', '{hosting}', true, 2),
	('路可', '{hosting}', true, 3),
	('Gandi', '{domain}', false, 4),
	('GoDaddy', '{domain}', false, 5),
	('Cloudflare', '{domain,cdn}', false, 6),
	('HiNet', '{domain}', false, 7),
	('精立', '{domain}', false, 8)
ON CONFLICT ("name") DO NOTHING;--> statement-breakpoint
UPDATE "services" SET "provider" = 'A2' WHERE lower(trim("provider")) = 'a2' AND "provider" <> 'A2';--> statement-breakpoint
UPDATE "services" SET "provider" = 'Kinsta' WHERE lower(trim("provider")) = 'kinsta' AND "provider" <> 'Kinsta';--> statement-breakpoint
UPDATE "services" SET "provider" = '路可' WHERE trim("provider") = '路可' AND "provider" <> '路可';--> statement-breakpoint
UPDATE "services" SET "provider" = 'Gandi' WHERE lower(trim("provider")) = 'gandi' AND "provider" <> 'Gandi';--> statement-breakpoint
UPDATE "services" SET "provider" = 'GoDaddy' WHERE lower(trim("provider")) = 'godaddy' AND "provider" <> 'GoDaddy';--> statement-breakpoint
UPDATE "services" SET "provider" = 'Cloudflare' WHERE lower(trim("provider")) = 'cloudflare' AND "provider" <> 'Cloudflare';--> statement-breakpoint
UPDATE "services" SET "provider" = 'HiNet' WHERE lower(trim("provider")) = 'hinet' AND "provider" <> 'HiNet';--> statement-breakpoint
UPDATE "services" SET "provider" = '精立' WHERE trim("provider") = '精立' AND "provider" <> '精立';
