ALTER TABLE `drawings` ADD `size` integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
UPDATE `drawings` SET `size` = COALESCE((SELECT length(`data`) FROM `blobs` WHERE `key` = `drawings`.`r2_key`), 0);
