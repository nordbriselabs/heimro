CREATE TABLE `contact` (
	`id` text PRIMARY KEY NOT NULL,
	`property_id` text,
	`name` text NOT NULL,
	`company` text,
	`trade` text NOT NULL,
	`phone` text,
	`email` text,
	`website` text,
	`note` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`deleted_at` integer,
	FOREIGN KEY (`property_id`) REFERENCES `property`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `contact_property_id_idx` ON `contact` (`property_id`);--> statement-breakpoint
CREATE INDEX `contact_updated_at_idx` ON `contact` (`updated_at`);--> statement-breakpoint
CREATE TABLE `device` (
	`id` text PRIMARY KEY NOT NULL,
	`property_id` text NOT NULL,
	`room_id` text,
	`contact_id` text,
	`name` text NOT NULL,
	`manufacturer` text,
	`model` text,
	`serial_number` text,
	`installed_at` text,
	`note` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`deleted_at` integer,
	FOREIGN KEY (`property_id`) REFERENCES `property`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`room_id`) REFERENCES `room`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`contact_id`) REFERENCES `contact`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `device_property_id_idx` ON `device` (`property_id`);--> statement-breakpoint
CREATE INDEX `device_room_id_idx` ON `device` (`room_id`);--> statement-breakpoint
CREATE INDEX `device_contact_id_idx` ON `device` (`contact_id`);--> statement-breakpoint
CREATE INDEX `device_updated_at_idx` ON `device` (`updated_at`);--> statement-breakpoint
CREATE INDEX `device_property_id_active_idx` ON `device` (`property_id`) WHERE "device"."deleted_at" is null;--> statement-breakpoint
CREATE INDEX `device_room_id_active_idx` ON `device` (`room_id`) WHERE "device"."deleted_at" is null;--> statement-breakpoint
CREATE TABLE `document` (
	`id` text PRIMARY KEY NOT NULL,
	`property_id` text NOT NULL,
	`room_id` text,
	`device_id` text,
	`contact_id` text,
	`title` text NOT NULL,
	`vendor` text,
	`date` text,
	`amount_cents` integer,
	`currency` text DEFAULT 'EUR' NOT NULL,
	`warranty_until` text,
	`file_path` text NOT NULL,
	`file_type` text NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`deleted_at` integer,
	FOREIGN KEY (`property_id`) REFERENCES `property`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`room_id`) REFERENCES `room`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`device_id`) REFERENCES `device`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`contact_id`) REFERENCES `contact`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `document_property_id_idx` ON `document` (`property_id`);--> statement-breakpoint
CREATE INDEX `document_room_id_idx` ON `document` (`room_id`);--> statement-breakpoint
CREATE INDEX `document_device_id_idx` ON `document` (`device_id`);--> statement-breakpoint
CREATE INDEX `document_contact_id_idx` ON `document` (`contact_id`);--> statement-breakpoint
CREATE INDEX `document_updated_at_idx` ON `document` (`updated_at`);--> statement-breakpoint
CREATE INDEX `document_property_id_date_active_idx` ON `document` (`property_id`,`date`) WHERE "document"."deleted_at" is null;--> statement-breakpoint
CREATE INDEX `document_room_id_date_active_idx` ON `document` (`room_id`,`date`) WHERE "document"."deleted_at" is null;--> statement-breakpoint
CREATE TABLE `material` (
	`id` text PRIMARY KEY NOT NULL,
	`room_id` text NOT NULL,
	`wall_id` text,
	`category` text NOT NULL,
	`manufacturer` text,
	`product` text,
	`color_code` text,
	`batch` text,
	`quantity` real,
	`unit` text,
	`shop` text,
	`purchased_at` text,
	`label_photo_id` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`deleted_at` integer,
	FOREIGN KEY (`room_id`) REFERENCES `room`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`wall_id`) REFERENCES `wall`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`label_photo_id`) REFERENCES `photo`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `material_room_id_idx` ON `material` (`room_id`);--> statement-breakpoint
CREATE INDEX `material_wall_id_idx` ON `material` (`wall_id`);--> statement-breakpoint
CREATE INDEX `material_label_photo_id_idx` ON `material` (`label_photo_id`);--> statement-breakpoint
CREATE INDEX `material_updated_at_idx` ON `material` (`updated_at`);--> statement-breakpoint
CREATE INDEX `material_room_id_active_idx` ON `material` (`room_id`) WHERE "material"."deleted_at" is null;--> statement-breakpoint
CREATE TABLE `reminder` (
	`id` text PRIMARY KEY NOT NULL,
	`document_id` text NOT NULL,
	`remind_at` text NOT NULL,
	`done` integer DEFAULT 0 NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`deleted_at` integer,
	FOREIGN KEY (`document_id`) REFERENCES `document`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `reminder_document_id_idx` ON `reminder` (`document_id`);--> statement-breakpoint
CREATE INDEX `reminder_updated_at_idx` ON `reminder` (`updated_at`);--> statement-breakpoint
CREATE UNIQUE INDEX `reminder_document_id_active_unique_idx` ON `reminder` (`document_id`) WHERE "reminder"."deleted_at" is null;--> statement-breakpoint
CREATE INDEX `reminder_remind_at_active_idx` ON `reminder` (`remind_at`) WHERE "reminder"."deleted_at" is null;