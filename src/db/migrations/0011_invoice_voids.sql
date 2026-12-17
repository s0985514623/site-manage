CREATE TABLE "invoice_voids" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"invoice_no" text NOT NULL,
	"period_start" date NOT NULL,
	"invoiced_on" date,
	"voided_on" date NOT NULL,
	"reason" text NOT NULL,
	"quote_id" uuid,
	"quote_no" text,
	"client_name" text,
	"amount" numeric(12, 2),
	"actor" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "invoice_voids" ADD CONSTRAINT "invoice_voids_quote_id_quotes_id_fk" FOREIGN KEY ("quote_id") REFERENCES "public"."quotes"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "invoice_voids_period_no_key" ON "invoice_voids" USING btree ("period_start","invoice_no");--> statement-breakpoint
CREATE INDEX "invoice_voids_quote_idx" ON "invoice_voids" USING btree ("quote_id");