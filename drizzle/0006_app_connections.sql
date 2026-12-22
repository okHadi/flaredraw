-- The Google-based sign-in for MCP never ran on this fork, so its tables are empty.
DROP TABLE `mcp_oauth_clients`;
--> statement-breakpoint
DROP TABLE `mcp_oauth_codes`;
--> statement-breakpoint
DROP TABLE `mcp_oauth_tokens`;
--> statement-breakpoint
CREATE TABLE `connection_codes` (
	`code_hash` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`client_id` text NOT NULL,
	`client_name` text NOT NULL,
	`redirect_uri` text NOT NULL,
	`code_challenge` text NOT NULL,
	`expires_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `connections` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`client_id` text NOT NULL,
	`client_name` text NOT NULL,
	`access_hash` text NOT NULL,
	`access_expires_at` integer NOT NULL,
	`refresh_hash` text NOT NULL,
	`refresh_expires_at` integer NOT NULL,
	`previous_refresh_hash` text,
	`refreshed_at` integer NOT NULL,
	`created_at` text NOT NULL,
	`last_used_at` text,
	FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `connections_access_hash_unique` ON `connections` (`access_hash`);
--> statement-breakpoint
CREATE UNIQUE INDEX `connections_refresh_hash_unique` ON `connections` (`refresh_hash`);
--> statement-breakpoint
CREATE INDEX `connections_previous_refresh_hash` ON `connections` (`previous_refresh_hash`);
--> statement-breakpoint
CREATE INDEX `connections_user` ON `connections` (`user_id`);
