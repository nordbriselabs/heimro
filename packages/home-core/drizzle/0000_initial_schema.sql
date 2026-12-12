CREATE TABLE `change_log` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`entity` text NOT NULL,
	`entity_id` text NOT NULL,
	`op` text NOT NULL,
	`changed_fields` text,
	`changed_at` integer NOT NULL,
	`device_id` text NOT NULL,
	`synced_at` integer
);
--> statement-breakpoint
CREATE INDEX `change_log_changed_at_idx` ON `change_log` (`changed_at`);--> statement-breakpoint
CREATE TABLE `device_local` (
	`key` text PRIMARY KEY NOT NULL,
	`value` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `floor` (
	`id` text PRIMARY KEY NOT NULL,
	`property_id` text NOT NULL,
	`name` text NOT NULL,
	`sort_order` integer NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`deleted_at` integer,
	FOREIGN KEY (`property_id`) REFERENCES `property`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `floor_property_id_idx` ON `floor` (`property_id`);--> statement-breakpoint
CREATE INDEX `floor_updated_at_idx` ON `floor` (`updated_at`);--> statement-breakpoint
CREATE INDEX `floor_property_id_sort_order_active_idx` ON `floor` (`property_id`,`sort_order`) WHERE "floor"."deleted_at" is null;--> statement-breakpoint
CREATE TABLE `photo` (
	`id` text PRIMARY KEY NOT NULL,
	`property_id` text NOT NULL,
	`room_id` text,
	`wall_id` text,
	`file_path` text NOT NULL,
	`width_px` integer NOT NULL,
	`height_px` integer NOT NULL,
	`stage` text NOT NULL,
	`taken_at` integer NOT NULL,
	`note` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`deleted_at` integer,
	FOREIGN KEY (`property_id`) REFERENCES `property`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`room_id`) REFERENCES `room`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`wall_id`) REFERENCES `wall`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `photo_property_id_idx` ON `photo` (`property_id`);--> statement-breakpoint
CREATE INDEX `photo_room_id_idx` ON `photo` (`room_id`);--> statement-breakpoint
CREATE INDEX `photo_wall_id_idx` ON `photo` (`wall_id`);--> statement-breakpoint
CREATE INDEX `photo_updated_at_idx` ON `photo` (`updated_at`);--> statement-breakpoint
CREATE INDEX `photo_wall_id_taken_at_active_idx` ON `photo` (`wall_id`,`taken_at`) WHERE "photo"."deleted_at" is null;--> statement-breakpoint
CREATE INDEX `photo_room_id_taken_at_active_idx` ON `photo` (`room_id`,`taken_at`) WHERE "photo"."deleted_at" is null;--> statement-breakpoint
CREATE TABLE `property` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`address` text,
	`cover_photo_id` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`deleted_at` integer,
	FOREIGN KEY (`cover_photo_id`) REFERENCES `photo`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `property_cover_photo_id_idx` ON `property` (`cover_photo_id`);--> statement-breakpoint
CREATE INDEX `property_updated_at_idx` ON `property` (`updated_at`);--> statement-breakpoint
CREATE TABLE `room` (
	`id` text PRIMARY KEY NOT NULL,
	`floor_id` text NOT NULL,
	`name` text NOT NULL,
	`notes` text,
	`sort_order` integer NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`deleted_at` integer,
	FOREIGN KEY (`floor_id`) REFERENCES `floor`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `room_floor_id_idx` ON `room` (`floor_id`);--> statement-breakpoint
CREATE INDEX `room_updated_at_idx` ON `room` (`updated_at`);--> statement-breakpoint
CREATE INDEX `room_floor_id_sort_order_active_idx` ON `room` (`floor_id`,`sort_order`) WHERE "room"."deleted_at" is null;--> statement-breakpoint
CREATE TABLE `wall` (
	`id` text PRIMARY KEY NOT NULL,
	`room_id` text NOT NULL,
	`name` text NOT NULL,
	`width_cm` integer,
	`height_cm` integer,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`deleted_at` integer,
	FOREIGN KEY (`room_id`) REFERENCES `room`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `wall_room_id_idx` ON `wall` (`room_id`);--> statement-breakpoint
CREATE INDEX `wall_updated_at_idx` ON `wall` (`updated_at`);--> statement-breakpoint
CREATE INDEX `wall_room_id_active_idx` ON `wall` (`room_id`) WHERE "wall"."deleted_at" is null;