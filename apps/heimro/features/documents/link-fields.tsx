/**
 * The fields that link a device, and later a document, to a room and a contact (#474). An empty
 * list says where its entries come from; one that could not be read says why, and the choice made
 * before stays.
 */
import type { Contact, EntityId } from '@nordbrise/home-core';
import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';
import { Text } from 'react-native';

import { repositoryErrorKeys } from '../../services/data-access/repository-error-message';
import { ActionButton } from '../ui/action-button';
import { ChoiceField } from '../ui/choice-field';
import type { ChoicesRead, FloorRooms } from './link-choices';

/** What both fields take. */
interface LinkFieldProps<Entry> {
  readonly label: string;
  readonly read: ChoicesRead<Entry>;
  /** Reads the list again after a failed read. */
  readonly onReload: () => void;
  readonly chosen: EntityId | null;
  readonly onChoose: (id: EntityId | null) => void;
  /** Why the choice was refused, or null. */
  readonly issue: string | null;
  /** What to know about the choice, or null. */
  readonly hint: string | null;
}

/** Choosing a room of the home, by floor, or none. */
export function RoomField({ read, onReload, ...field }: LinkFieldProps<FloorRooms>) {
  const { t } = useTranslation();
  return (
    <ChoiceField
      {...field}
      none={t('linkField.noRoom')}
      groups={entriesOf(read).map(({ floor, rooms }) => ({ title: floor, choices: rooms }))}
    >
      {() => <ListNote read={read} empty={t('linkField.roomsEmpty')} onReload={onReload} />}
    </ChoiceField>
  );
}

/** Props of `ContactField`. */
export interface ContactFieldProps extends LinkFieldProps<Contact> {
  /** "Neuer Kontakt": opens the form of a contact; the caller chooses the new one. */
  readonly onCreate: () => void;
}

/** Choosing a contact, a new one, or none. */
export function ContactField({ read, onReload, onCreate, ...field }: ContactFieldProps) {
  const { t } = useTranslation();
  const choices = entriesOf(read).map((contact) => ({
    id: contact.id,
    name: contactName(contact, t),
  }));
  return (
    <ChoiceField {...field} none={t('linkField.noContact')} groups={[{ title: null, choices }]}>
      {(close) => (
        <>
          <ActionButton
            label={t('linkField.newContact')}
            onPress={() => {
              close();
              onCreate();
            }}
          />
          <ListNote read={read} empty={t('linkField.contactsEmpty')} onReload={onReload} />
        </>
      )}
    </ChoiceField>
  );
}

function entriesOf<Entry>(read: ChoicesRead<Entry>): readonly Entry[] {
  return read.kind === 'read' ? read.entries : [];
}

/** Name, company where it says more, and trade: two contacts may share a name. */
export function contactName({ name, company, trade }: Contact, t: TFunction): string {
  const parts = [name, company === name ? null : company, t(`contactTrade.${trade}`)];
  return parts.filter((part) => part !== null).join(', ');
}

/** Why there is nothing to choose, with a retry where reading again can help. */
function ListNote({
  read,
  empty,
  onReload,
}: {
  readonly read: ChoicesRead<unknown>;
  readonly empty: string;
  readonly onReload: () => void;
}) {
  const { t } = useTranslation();
  if (read.kind === 'read') return read.entries.length === 0 ? <Text>{empty}</Text> : null;
  const { message, action } = repositoryErrorKeys(read.error);
  return (
    <>
      <Text>{t(message)}</Text>
      {/* No read fails for lack of storage; should one anyhow, reading again is no fix. */}
      {action === null || action.kind === 'manage-storage' ? null : (
        <ActionButton label={t(action.label)} onPress={onReload} />
      )}
    </>
  );
}
