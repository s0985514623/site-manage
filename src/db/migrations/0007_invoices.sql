ALTER TYPE "public"."notify_kind" ADD VALUE 'invoice_blank';--> statement-breakpoint
CREATE TABLE "invoice_tracks" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"period_start" date NOT NULL,
	"prefix" text NOT NULL,
	"start_no" integer NOT NULL,
	"end_no" integer NOT NULL,
	"note" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "invoice_tracks_range" CHECK ("invoice_tracks"."end_no" >= "invoice_tracks"."start_no")
);
--> statement-breakpoint
ALTER TABLE "quotes" ADD COLUMN "invoiced_on" date;--> statement-breakpoint
ALTER TABLE "quotes" ADD COLUMN "invoice_no" text;--> statement-breakpoint
CREATE INDEX "invoice_tracks_period_idx" ON "invoice_tracks" USING btree ("period_start");--> statement-breakpoint
CREATE INDEX "quotes_invoice_no_idx" ON "quotes" USING btree ("invoice_no");--> statement-breakpoint
-- 每週一 09:00 跑；路由自己判斷「單月的第一個週一」才提醒。next_run_at 留 NULL：第一次 tick 只排定、不補跑。
INSERT INTO "scheduled_tasks" ("name", "kind", "job", "frequency", "interval_minutes", "time_of_day", "weekday", "system") VALUES
	('空白發票上傳提醒', 'builtin', 'invoice-blank', 'weekly', NULL, '09:00', 1, true);
