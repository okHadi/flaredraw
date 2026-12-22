CREATE TABLE `organization` (
	`id` integer PRIMARY KEY NOT NULL CHECK (`id` = 1),
	`name` text NOT NULL,
	`created_at` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `members` (
	`user_id` text PRIMARY KEY NOT NULL,
	`role` text NOT NULL,
	`created_at` text NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `invites` (
	`id` text PRIMARY KEY NOT NULL,
	`email` text NOT NULL,
	`role` text NOT NULL,
	`token_hash` text NOT NULL,
	`invited_by` text NOT NULL,
	`expires_at` text NOT NULL,
	`created_at` text NOT NULL,
	FOREIGN KEY (`invited_by`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `invites_email_unique` ON `invites` (`email`);
--> statement-breakpoint
CREATE UNIQUE INDEX `invites_token_hash_unique` ON `invites` (`token_hash`);
--> statement-breakpoint
CREATE TABLE `drawing_members` (
	`drawing_id` text NOT NULL,
	`user_id` text NOT NULL,
	`role` text NOT NULL,
	PRIMARY KEY (`drawing_id`, `user_id`),
	FOREIGN KEY (`drawing_id`) REFERENCES `drawings`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `drawing_members_user` ON `drawing_members` (`user_id`);
--> statement-breakpoint
CREATE TABLE `drawing_versions` (
	`id` text PRIMARY KEY NOT NULL,
	`drawing_id` text NOT NULL,
	`rev` integer NOT NULL,
	`name` text,
	`author_id` text,
	`element_count` integer,
	`blob_key` text NOT NULL,
	`created_at` text NOT NULL,
	FOREIGN KEY (`drawing_id`) REFERENCES `drawings`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `drawing_versions_rev` ON `drawing_versions` (`drawing_id`, `rev`);
--> statement-breakpoint
CREATE TABLE `comments` (
	`id` text PRIMARY KEY NOT NULL,
	`drawing_id` text NOT NULL,
	`parent_id` text,
	`author_id` text NOT NULL,
	`body` text NOT NULL,
	`x` real,
	`y` real,
	`element_id` text,
	`dx` real,
	`dy` real,
	`resolved_at` text,
	`created_at` text NOT NULL,
	FOREIGN KEY (`drawing_id`) REFERENCES `drawings`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`parent_id`) REFERENCES `comments`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`author_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `comments_drawing` ON `comments` (`drawing_id`);
--> statement-breakpoint
CREATE INDEX `comments_parent` ON `comments` (`parent_id`);
--> statement-breakpoint
ALTER TABLE `drawings` ADD `org_role` text;
--> statement-breakpoint
ALTER TABLE `drawings` ADD `rev` integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE `drawings` ADD `comments_rev` integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE `drawings` ADD `updated_by` text;
--> statement-breakpoint
ALTER TABLE `drawings` ADD `last_version_at` text;
--> statement-breakpoint
CREATE INDEX `drawings_user` ON `drawings` (`user_id`);
--> statement-breakpoint
-- Existing installs: the oldest account becomes the owner, everyone else a member.
INSERT INTO `organization` (`id`, `name`, `created_at`)
	SELECT 1, 'My team', strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE EXISTS (SELECT 1 FROM `user`);
--> statement-breakpoint
INSERT INTO `members` (`user_id`, `role`, `created_at`)
	SELECT `id`, CASE WHEN `id` = (SELECT `id` FROM `user` ORDER BY `createdAt`, `id` LIMIT 1) THEN 'owner' ELSE 'member' END, `createdAt` FROM `user`;
--> statement-breakpoint
-- Links that were already handed out keep working. New boards start private.
UPDATE `drawings` SET `updated_by` = `user_id`, `is_public` = CASE WHEN `share_id` IS NULL THEN 0 ELSE 1 END;
--> statement-breakpoint
-- A public link now shows the live board, so the old frozen copies move into version history.
INSERT INTO `drawing_versions` (`id`, `drawing_id`, `rev`, `name`, `author_id`, `blob_key`, `created_at`)
	SELECT 'share-' || s.`id`, s.`drawing_id`, -s.rowid, 'Copy from when the link was first shared', d.`user_id`, s.`r2_key`, strftime('%Y-%m-%dT%H:%M:%fZ', s.`created_at`)
	FROM `shares` s JOIN `drawings` d ON d.`id` = s.`drawing_id`;
--> statement-breakpoint
UPDATE `shares` SET `r2_key` = (SELECT `r2_key` FROM `drawings` d WHERE d.`id` = `shares`.`drawing_id`) WHERE `drawing_id` IN (SELECT `id` FROM `drawings`);
