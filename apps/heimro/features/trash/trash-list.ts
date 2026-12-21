/**
 * What the trash screen shows (#189; spec → Screen "Trash"; ADR-0026 §1): every trash group with
 * the kind and name of its root ("Raum Küche", "Foto vom 12.03.2026, Rohbau") and what lies in the
 * trash with it ("2 Wände, 5 Fotos"). Pure over the data access, so the screen only renders the
 * result and the tests need no navigator. The groups and their order are home-core's
 * (`TrashRepository.listGroups`: newest first).
 */
import type { CascadeCounts, SyncedEntity, TrashGroupListItem } from '@nordbrise/home-core';
import type { ParseKeys, TFunction } from 'i18next';

import { format } from '../../i18n/format';
import type { DataAccess } from '../../services/data-access/data-access';
import { cascadeCountsText, cascadeItemsText } from './cascade-delete';

/** The outcome of reading the trash, discriminated by `kind`. */
export type TrashListLoad =
  /** The groups, newest first; empty for an empty trash. */
  | { readonly kind: 'ready'; readonly groups: readonly TrashGroupListItem[] }
  /** The database did not start (safe mode): there is no repository to ask. */
  | { readonly kind: 'data-unavailable' }
  /** The repository threw; the screen maps the error with `repositoryErrorKeys`. */
  | { readonly kind: 'failed'; readonly error: unknown };

/** Reads the trash groups. Never throws: a failed read is a `failed` outcome. */
export function loadTrashList(access: DataAccess): TrashListLoad {
  if (access.kind === 'unavailable') return { kind: 'data-unavailable' };
  try {
    return { kind: 'ready', groups: access.repositories.trash.listGroups() };
  } catch (error: unknown) {
    return { kind: 'failed', error };
  }
}

/** A key of `trash.kind`, one per table. */
type KindKey = Extract<ParseKeys, `trash.kind.${string}`>;

/**
 * The word for the kind of a group's root, per table. Every synced table is listed, so a new one
 * fails the type check until it gets its word.
 */
const KIND_KEYS: Readonly<Record<SyncedEntity, KindKey>> = Object.freeze({
  property: 'trash.kind.property',
  floor: 'trash.kind.floor',
  room: 'trash.kind.room',
  wall: 'trash.kind.wall',
  photo: 'trash.kind.photo',
  annotation: 'trash.kind.annotation',
  measurement: 'trash.kind.measurement',
  calibration: 'trash.kind.calibration',
  photo_alignment: 'trash.kind.photoAlignment',
  material: 'trash.kind.material',
  device: 'trash.kind.device',
  document: 'trash.kind.document',
  reminder: 'trash.kind.reminder',
  contact: 'trash.kind.contact',
  event: 'trash.kind.event',
  event_photo: 'trash.kind.eventPhoto',
  event_material: 'trash.kind.eventMaterial',
  event_document: 'trash.kind.eventDocument',
  setting: 'trash.kind.setting',
});

/**
 * What a row calls the group: kind and name of its root ("Raum Küche"); a Photo by the day it was
 * taken and its stage; the kind alone where there is no name to show (damaged data, or a table
 * without a name). The name is the user's own text, passed only as a value, never as a key.
 */
export function trashGroupTitle(group: TrashGroupListItem, t: TFunction): string {
  const kind = t(KIND_KEYS[group.root.entity]);
  const { label } = group;
  switch (label.kind) {
    case 'name':
      return label.name === null ? kind : t('trash.named', { kind, name: label.name });
    case 'photo': {
      const stage = t(`photoStage.${label.stage}`);
      return label.takenAt === null
        ? t('trash.photoUndated', { stage })
        : t('trash.photo', { date: format.date(label.takenAt), stage });
    }
    case 'none':
      return kind;
  }
}

/**
 * What lies in the trash with the root, as the delete dialog names it ("2 Wände, 5 Fotos"; for a
 * Photo what is drawn on it, for a marking its measurements), or null if nothing that the dialog
 * names went along. The root itself
 * is not counted: the summary counts it with its table.
 */
export function trashGroupContents(group: TrashGroupListItem, t: TFunction): string | null {
  const { entity } = group.root;
  const counts: CascadeCounts = {
    ...group.counts,
    [entity]: (group.counts[entity] ?? 0) - 1,
  };
  return entity === 'photo' || entity === 'annotation'
    ? cascadeItemsText(entity, counts, t)
    : cascadeCountsText(counts, t);
}
