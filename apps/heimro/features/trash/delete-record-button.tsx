/**
 * "Löschen" on the page of a contact, device or document (#481): the shared delete flow
 * (`cascade-delete.ts`) with the way back to the lists of the Documents tab after it.
 */
import type { Contact, Device, Document } from '@nordbrise/home-core';
import { useTranslation } from 'react-i18next';

import type { Repositories } from '../../services/data-access/guarded-repositories';
import { leaveToDocuments } from '../navigation/leave-to-documents';
import { ActionButton } from '../ui/action-button';
import { useCascadeDelete } from './use-cascade-delete';

/** What the page shows. */
export type DeletableRecord =
  | { readonly kind: 'contact'; readonly record: Contact }
  | { readonly kind: 'device'; readonly record: Device }
  | { readonly kind: 'document'; readonly record: Document };

const LABEL_KEYS = Object.freeze({
  contact: 'cascadeDelete.deleteContact',
  device: 'cascadeDelete.deleteDevice',
  document: 'cascadeDelete.deleteDocument',
} as const);

/** Asks before it deletes; `reload` reads the page again if what is stored is open after a failure. */
export function DeleteRecordButton({
  item,
  repositories: { trash, document },
  reload,
}: {
  readonly item: DeletableRecord;
  readonly repositories: Pick<Repositories, 'trash' | 'document'>;
  readonly reload: () => void;
}) {
  const { t } = useTranslation();
  const startDelete = useCascadeDelete({ onDeleted: leaveToDocuments, onReload: reload });
  const { kind } = item;
  const { id } = item.record;
  const root = { entity: kind, id };
  const start = () => {
    const request = {
      name: item.kind === 'document' ? item.record.title : item.record.name,
      countCascade: () => trash.countCascade(root),
      moveToTrash: () => trash.moveToTrash(root),
    };
    startDelete(
      kind === 'device'
        ? { ...request, kind, countDocuments: () => document.listByDevice(id).length }
        : { ...request, kind },
    );
  };
  return <ActionButton label={t(LABEL_KEYS[kind])} onPress={start} />;
}
