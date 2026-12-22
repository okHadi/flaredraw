-- Boards that a person gets when they accept their invite.
CREATE TABLE `invite_boards` (
	`invite_id` text NOT NULL,
	`drawing_id` text NOT NULL,
	`role` text NOT NULL,
	PRIMARY KEY(`invite_id`, `drawing_id`),
	FOREIGN KEY (`invite_id`) REFERENCES `invites`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`drawing_id`) REFERENCES `drawings`(`id`) ON UPDATE no action ON DELETE cascade
);
