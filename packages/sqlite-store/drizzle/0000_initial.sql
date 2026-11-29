CREATE TABLE `environments` (
	`id` text PRIMARY KEY NOT NULL,
	`revision` integer NOT NULL,
	`definition` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `requests` (
	`id` text PRIMARY KEY NOT NULL,
	`revision` integer NOT NULL,
	`definition` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `runs` (
	`run_id` text PRIMARY KEY NOT NULL,
	`workflow_id` text NOT NULL,
	`workflow_revision` integer NOT NULL,
	`environment_id` text,
	`status` text NOT NULL,
	`started_at` text NOT NULL,
	`finished_at` text,
	`record` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `runs_workflow_started` ON `runs` (`workflow_id`,`started_at`);--> statement-breakpoint
CREATE INDEX `runs_status` ON `runs` (`status`);--> statement-breakpoint
CREATE TABLE `workflows` (
	`id` text PRIMARY KEY NOT NULL,
	`revision` integer NOT NULL,
	`definition` text NOT NULL
);
