/**
 * The fields that link a device (#474) or a document (#475) to a room and a contact, and a document
 * to a device. An empty list says where its entries come from; one that could not be read says why,
 * and the choice made before stays.
 */
import type { Contact, EntityId } from '@nordbrise/home-core';
import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';
import { Text } from 'react-native';

import { repositoryErrorKeys } from '../../services/data-access/repository-error-message';
import { ActionButton } from '../ui/action-button';
import { ChoiceField, type Choice, type ChoiceFieldProps } from '../ui/choice-field';
import type { DeviceEntry } from './documents-tab';
import type { ChoicesRead, FloorRooms } from './link-choices';
import { roomLabel } from './room-label';

/** What every field takes. */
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
  /** Shown but not to be changed now. */
  readonly disabled?: boolean;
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

/** What a field takes whose list has a button for a new entry. */
interface CreatingFieldProps<Entry> extends LinkFieldProps<Entry> {
  /** Opens the form of a new entry; the caller chooses the new one. */
  readonly onCreate: () => void;
}

/** Choosing a contact, a new one ("Neuer Kontakt"), or none. */
export function ContactField(props: CreatingFieldProps<Contact>) {
  const { t } = useTranslation();
  return (
    <CreatingField
      {...props}
      none={t('linkField.noContact')}
      create={t('linkField.newContact')}
      empty={t('linkField.contactsEmpty')}
      choiceOf={(contact) => ({ id: contact.id, name: contactName(contact, t) })}
    />
  );
}

/** Choosing a device, a new one ("Neues Gerät"), or none. The room tells two of a name apart. */
export function DeviceField(props: CreatingFieldProps<DeviceEntry>) {
  const { t } = useTranslation();
  return (
    <CreatingField
      {...props}
      none={t('linkField.noDevice')}
      create={t('linkField.newDevice')}
      empty={t('linkField.devicesEmpty')}
      choiceOf={({ device, room }) => ({
        id: device.id,
        name: room === null ? device.name : `${device.name}, ${roomLabel(room, t)}`,
      })}
    />
  );
}

/** A field with one list, and above it the button for a new entry. */
function CreatingField<Entry>({
  read,
  onReload,
  onCreate,
  create,
  empty,
  choiceOf,
  ...field
}: CreatingFieldProps<Entry> &
  Pick<ChoiceFieldProps, 'none'> & {
    readonly create: string;
    readonly empty: string;
    readonly choiceOf: (entry: Entry) => Choice;
  }) {
  return (
    <ChoiceField {...field} groups={[{ title: null, choices: entriesOf(read).map(choiceOf) }]}>
      {(close) => (
        <>
          <ActionButton
            label={create}
            onPress={() => {
              close();
              onCreate();
            }}
          />
          <ListNote read={read} empty={empty} onReload={onReload} />
        </>
      )}
    </ChoiceField>
  );
}

/** The entries of `read`; none while they could not be read. */
export function entriesOf<Entry>(read: ChoicesRead<Entry>): readonly Entry[] {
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
