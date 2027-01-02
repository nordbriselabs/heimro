/**
 * Counting the label photos among the photos a delete or a trash group takes (ADR-0062 §4). The
 * counts per table stay as they are, since the purge compares them with what the user confirmed;
 * this number comes on top, so a dialog can name label photos on their own.
 */
import { and, count, eq, inArray } from 'drizzle-orm';
import { LABEL_STAGE } from '../entities/photo';
import { photo } from '../schema/tables';
import type { EntityId } from '../sync';
import type { GroupReader } from './purge-group';

/** How many IDs one `IN (…)` list binds, far below SQLite's limit on bound parameters. */
const IDS_PER_STATEMENT = 500;

/**
 * How many of the photos `photoIds` have exactly the stage `label`, active or in the trash. A
 * stage this version does not know is no label photo here; only a read that returns the photo
 * fails on it. No statement for an empty list.
 */
export function countLabelPhotos(reader: GroupReader, photoIds: readonly EntityId[]): number {
  let labelPhotos = 0;
  for (let start = 0; start < photoIds.length; start += IDS_PER_STATEMENT) {
    const slice = photoIds.slice(start, start + IDS_PER_STATEMENT);
    const rows = reader.run('photo', (db) =>
      db
        .select({ labels: count() })
        .from(photo)
        .where(and(eq(photo.stage, LABEL_STAGE), inArray(photo.id, slice)))
        .all(),
    );
    for (const { labels } of rows) labelPhotos += labels;
  }
  return labelPhotos;
}
