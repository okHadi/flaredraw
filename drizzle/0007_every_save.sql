-- One row per save: what changed since the save before it (gzipped). See modules/drawings/history.ts.
CREATE TABLE `drawing_saves` (
	`drawing_id` text NOT NULL,
	`rev` integer NOT NULL,
	`author_id` text,
	`element_count` integer NOT NULL,
	`files` text DEFAULT '[]' NOT NULL,
	`data` blob NOT NULL,
	`created_at` text NOT NULL,
	PRIMARY KEY(`drawing_id`, `rev`),
	FOREIGN KEY (`drawing_id`) REFERENCES `drawings`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
-- Saves since the last full copy. null = there is no full copy to build on yet.
ALTER TABLE `drawings` ADD `saves_since_full` integer;
--> statement-breakpoint
-- Ids of the images a full copy needs, so images that no version needs can be removed.
ALTER TABLE `drawing_versions` ADD `files` text DEFAULT '[]' NOT NULL;
--> statement-breakpoint
UPDATE `drawing_versions` SET `files` = (
	SELECT json_group_array(substr(b.`key`, length('files/' || `drawing_versions`.`drawing_id` || '/') + 1))
	FROM `blobs` b
	WHERE substr(b.`key`, 1, length('files/' || `drawing_versions`.`drawing_id` || '/')) = 'files/' || `drawing_versions`.`drawing_id` || '/'
);
