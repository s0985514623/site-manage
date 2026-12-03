ALTER TABLE "sites" ADD COLUMN "sftp_host" text;--> statement-breakpoint
ALTER TABLE "sites" ADD COLUMN "sftp_port" integer;--> statement-breakpoint
ALTER TABLE "sites" ADD COLUMN "sftp_user" text;