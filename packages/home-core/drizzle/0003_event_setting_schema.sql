CREATE TABLE `event` (
	`id` text PRIMARY KEY NOT NULL,
	`property_id` text NOT NULL,
	`room_id` text,
	`wall_id` text,
	`title` text NOT NULL,
	`kind` text NOT NULL,
	`started_on` text NOT NULL,
	`ended_on` text,
	`cost_cents` integer,
	`currency` text DEFAULT 'EUR' NOT NULL,
	`contact_id` text,
	`note` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`deleted_at` integer,
	FOREIGN KEY (`property_id`) REFERENCES `property`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`room_id`) REFERENCES `room`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`wall_id`) REFERENCES `wall`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`contact_id`) REFERENCES `contact`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `event_property_id_idx` ON `event` (`property_id`);--> statement-breakpoint
CREATE INDEX `event_room_id_idx` ON `event` (`room_id`);--> statement-breakpoint
CREATE INDEX `event_wall_id_idx` ON `event` (`wall_id`);--> statement-breakpoint
CREATE INDEX `event_contact_id_idx` ON `event` (`contact_id`);--> statement-breakpoint
CREATE INDEX `event_updated_at_idx` ON `event` (`updated_at`);--> statement-breakpoint
CREATE INDEX `event_property_id_started_on_active_idx` ON `event` (`property_id`,`started_on`) WHERE "event"."deleted_at" is null;--> statement-breakpoint
CREATE INDEX `event_room_id_started_on_active_idx` ON `event` (`room_id`,`started_on`) WHERE "event"."deleted_at" is null;--> statement-breakpoint
CREATE TABLE `event_document` (
	`id` text PRIMARY KEY NOT NULL,
	`event_id` text NOT NULL,
	`document_id` text NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`deleted_at` integer,
	FOREIGN KEY (`event_id`) REFERENCES `event`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`document_id`) REFERENCES `document`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `event_document_event_id_idx` ON `event_document` (`event_id`);--> statement-breakpoint
CREATE INDEX `event_document_document_id_idx` ON `event_document` (`document_id`);--> statement-breakpoint
CREATE INDEX `event_document_updated_at_idx` ON `event_document` (`updated_at`);--> statement-breakpoint
CREATE UNIQUE INDEX `event_document_event_id_document_id_active_unique_idx` ON `event_document` (`event_id`,`document_id`) WHERE "event_document"."deleted_at" is null;--> statement-breakpoint
CREATE TABLE `event_material` (
	`id` text PRIMARY KEY NOT NULL,
	`event_id` text NOT NULL,
	`material_id` text NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`deleted_at` integer,
	FOREIGN KEY (`event_id`) REFERENCES `event`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`material_id`) REFERENCES `material`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `event_material_event_id_idx` ON `event_material` (`event_id`);--> statement-breakpoint
CREATE INDEX `event_material_material_id_idx` ON `event_material` (`material_id`);--> statement-breakpoint
CREATE INDEX `event_material_updated_at_idx` ON `event_material` (`updated_at`);--> statement-breakpoint
CREATE UNIQUE INDEX `event_material_event_id_material_id_active_unique_idx` ON `event_material` (`event_id`,`material_id`) WHERE "event_material"."deleted_at" is null;--> statement-breakpoint
CREATE TABLE `event_photo` (
	`id` text PRIMARY KEY NOT NULL,
	`event_id` text NOT NULL,
	`photo_id` text NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`deleted_at` integer,
	FOREIGN KEY (`event_id`) REFERENCES `event`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`photo_id`) REFERENCES `photo`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `event_photo_event_id_idx` ON `event_photo` (`event_id`);--> statement-breakpoint
CREATE INDEX `event_photo_photo_id_idx` ON `event_photo` (`photo_id`);--> statement-breakpoint
CREATE INDEX `event_photo_updated_at_idx` ON `event_photo` (`updated_at`);--> statement-breakpoint
CREATE UNIQUE INDEX `event_photo_event_id_photo_id_active_unique_idx` ON `event_photo` (`event_id`,`photo_id`) WHERE "event_photo"."deleted_at" is null;--> statement-breakpoint
CREATE TABLE `setting` (
	`id` text PRIMARY KEY NOT NULL,
	`key` text NOT NULL,
	`value` text NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`deleted_at` integer
);
--> statement-breakpoint
CREATE INDEX `setting_updated_at_idx` ON `setting` (`updated_at`);--> statement-breakpoint
CREATE UNIQUE INDEX `setting_key_active_unique_idx` ON `setting` (`key`) WHERE "setting"."deleted_at" is null;