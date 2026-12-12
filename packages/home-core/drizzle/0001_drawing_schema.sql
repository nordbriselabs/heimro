CREATE TABLE `annotation` (
	`id` text PRIMARY KEY NOT NULL,
	`photo_id` text NOT NULL,
	`kind` text NOT NULL,
	`utility_type` text NOT NULL,
	`points` text NOT NULL,
	`label` text,
	`note` text,
	`source_annotation_id` text,
	`is_transferred` integer DEFAULT 0 NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`deleted_at` integer,
	FOREIGN KEY (`photo_id`) REFERENCES `photo`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`source_annotation_id`) REFERENCES `annotation`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `annotation_photo_id_idx` ON `annotation` (`photo_id`);--> statement-breakpoint
CREATE INDEX `annotation_source_annotation_id_idx` ON `annotation` (`source_annotation_id`);--> statement-breakpoint
CREATE INDEX `annotation_updated_at_idx` ON `annotation` (`updated_at`);--> statement-breakpoint
CREATE INDEX `annotation_photo_id_active_idx` ON `annotation` (`photo_id`) WHERE "annotation"."deleted_at" is null;--> statement-breakpoint
CREATE TABLE `calibration` (
	`id` text PRIMARY KEY NOT NULL,
	`photo_id` text NOT NULL,
	`point_a` text NOT NULL,
	`point_b` text NOT NULL,
	`real_length_cm` real NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`deleted_at` integer,
	FOREIGN KEY (`photo_id`) REFERENCES `photo`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `calibration_photo_id_idx` ON `calibration` (`photo_id`);--> statement-breakpoint
CREATE INDEX `calibration_updated_at_idx` ON `calibration` (`updated_at`);--> statement-breakpoint
CREATE UNIQUE INDEX `calibration_photo_id_active_unique_idx` ON `calibration` (`photo_id`) WHERE "calibration"."deleted_at" is null;--> statement-breakpoint
CREATE TABLE `measurement` (
	`id` text PRIMARY KEY NOT NULL,
	`annotation_id` text NOT NULL,
	`reference` text NOT NULL,
	`distance_cm` real NOT NULL,
	`is_estimated` integer DEFAULT 0 NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`deleted_at` integer,
	FOREIGN KEY (`annotation_id`) REFERENCES `annotation`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `measurement_annotation_id_idx` ON `measurement` (`annotation_id`);--> statement-breakpoint
CREATE INDEX `measurement_updated_at_idx` ON `measurement` (`updated_at`);--> statement-breakpoint
CREATE INDEX `measurement_annotation_id_active_idx` ON `measurement` (`annotation_id`) WHERE "measurement"."deleted_at" is null;--> statement-breakpoint
CREATE TABLE `photo_alignment` (
	`id` text PRIMARY KEY NOT NULL,
	`base_photo_id` text NOT NULL,
	`overlay_photo_id` text NOT NULL,
	`transform` text NOT NULL,
	`control_points` text NOT NULL,
	`error_px` real NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`deleted_at` integer,
	FOREIGN KEY (`base_photo_id`) REFERENCES `photo`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`overlay_photo_id`) REFERENCES `photo`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `photo_alignment_base_photo_id_idx` ON `photo_alignment` (`base_photo_id`);--> statement-breakpoint
CREATE INDEX `photo_alignment_overlay_photo_id_idx` ON `photo_alignment` (`overlay_photo_id`);--> statement-breakpoint
CREATE INDEX `photo_alignment_updated_at_idx` ON `photo_alignment` (`updated_at`);--> statement-breakpoint
CREATE UNIQUE INDEX `photo_alignment_base_photo_id_overlay_photo_id_active_unique_idx` ON `photo_alignment` (`base_photo_id`,`overlay_photo_id`) WHERE "photo_alignment"."deleted_at" is null;