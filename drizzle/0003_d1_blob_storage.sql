CREATE TABLE IF NOT EXISTS `blobs` (
	`key` text PRIMARY KEY NOT NULL,
	`data` blob NOT NULL,
	`content_type` text,
	`updated_at` text DEFAULT (datetime('now')) NOT NULL
);
