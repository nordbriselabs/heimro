/**
 * The fields of a document's details (spec F5, #475), shared by "Dokument bearbeiten"
 * (`document-form.tsx`) and a new document (`new-document-form.tsx`, #476). They show the input and
 * report changes; what is stored, and how, is the form's.
 *
 * A chosen contact brings its name, which stays as a text once the link is removed. A chosen device
 * brings its room; another room next to it is explained at once and refused on saving.
 */
import { DOCUMENT_KINDS, type Contact, type EntityId } from '@nordbrise/home-core';
import type { TFunction } from 'i18next';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { StyleSheet, Text, View } from 'react-native';

import { format } from '../../i18n/format';
import { useNewContactRequest } from '../contacts/new-contact-request';
import { useNewDeviceRequest } from '../devices/new-device-request';
import { textOfDay } from '../ui/day-text';
import { FieldNote, formStyles, FormTextField, VERBATIM } from '../ui/form-text-field';
import { OptionChoice } from '../ui/option-choice';
import { useAnnouncement } from '../ui/save-failure';
import { documentIssueText } from './document-field-text';
import type { DocumentLinkChoices } from './link-choices';
import { ContactField, DeviceField, entriesOf, RoomField } from './link-fields';
import {
  DOCUMENT_FIELDS,
  typedValueIssue,
  type DocumentField,
  type DocumentFormInput,
  type DocumentIssue,
  type DocumentIssues,
  type DocumentLinkField,
  type DocumentTextField,
  type TypedValueField,
} from './save-document';
import { chosenWarrantyYears, WARRANTY_YEARS, warrantyEnd } from './warranty-end';

/** Props of `DocumentFields`. */
export interface DocumentFieldsProps {
  readonly input: DocumentFormInput;
  /** What the form started with: a link into the trash that is among it stays, with a hint. */
  readonly initial: DocumentFormInput;
  /** Why the last save refused a field. */
  readonly issues: DocumentIssues;
  /** The home whose contacts, rooms and devices are offered. */
  readonly propertyId: EntityId;
  readonly links: DocumentLinkChoices;
  /** The name that saving a link to `contact` stores next to it. */
  readonly vendorOf: (contact: Contact) => string;
  readonly onChange: (changes: Partial<DocumentFormInput>) => void;
  /** Shows the input without letting it change. */
  readonly disabled?: boolean;
}

/** Every field, one below the other. */
export function DocumentFields({
  input,
  initial,
  issues,
  propertyId,
  links,
  vendorOf,
  onChange,
  disabled = false,
}: DocumentFieldsProps) {
  const { t } = useTranslation();
  const { choices, devices, reload } = links;
  // A day or amount is checked once the user is done with it: each is unreadable at first.
  const [due, setDue] = useState<ReadonlySet<DocumentField>>(new Set());
  // A warranty was chosen in years while there was no date to count from.
  const [yearsNeedDate, setYearsNeedDate] = useState(false);

  const change = (changes: Partial<DocumentFormInput>) => {
    onChange(changes);
    setDue((previous) => new Set([...previous].filter((field) => !(field in changes))));
    if ('date' in changes) setYearsNeedDate(false);
  };

  const linkContact = (contact: Contact) =>
    change({ contactId: contact.id, vendor: vendorOf(contact) });
  const chooseContact = (id: EntityId | null) => {
    // The name stays as a text.
    if (id === null) change({ contactId: null });
    const contact = entriesOf(choices.contacts).find((one) => one.id === id);
    if (contact !== undefined) linkContact(contact);
  };
  const chooseDevice = (id: EntityId | null) => {
    // The room stays: the document can be there without the device.
    if (id === null) change({ deviceId: null });
    const entry = entriesOf(devices).find(({ device }) => device.id === id);
    if (entry !== undefined) change({ deviceId: id, roomId: entry.device.roomId });
  };
  const createContact = useNewContactRequest(propertyId, linkContact);
  // It starts with the room of the document, which so stays unless the user chooses another (#479).
  const createDevice = useNewDeviceRequest(
    propertyId,
    ({ id, roomId }) => change({ deviceId: id, roomId }),
    input.roomId,
  );

  const textOf = (field: DocumentField, issue: DocumentIssue | null | undefined): string | null =>
    issue === null || issue === undefined ? null : documentIssueText(field, issue, { t, format });
  /** What every text field gets. */
  const textField = (field: DocumentTextField) => ({
    label: t(`documentForm.label.${field}`),
    value: input[field],
    onChange: (typed: string) => change({ [field]: typed } as Partial<DocumentFormInput>),
    issue: textOf(field, issues[field]),
    disabled,
  });
  /** What a day or the amount gets. */
  const valueField = (field: TypedValueField) => ({
    ...textField(field),
    ...VERBATIM,
    // iOS only; Android's keyboards for numbers miss a second point or the minus, so it shows the
    // usual one.
    keyboardType: 'numbers-and-punctuation' as const,
    issue: textOf(field, issues[field] ?? (due.has(field) ? typedValueIssue(field, input) : null)),
    hint: t(field === 'amountCents' ? 'documentForm.amountHint' : 'deviceForm.dayHint'),
    // A new date can come after the end of the warranty, whose field says so.
    onBlur: () =>
      setDue(
        (previous) =>
          new Set([...previous, field, ...(field === 'date' ? ['warrantyUntil' as const] : [])]),
      ),
  });

  /** What the contact, the room and the device get; `offered` is null while nobody knows. */
  const linkField = (field: DocumentLinkField, offered: readonly EntityId[] | null) => {
    const chosen = input[field];
    const inTrash =
      chosen !== null && chosen === initial[field] && offered !== null && !offered.includes(chosen);
    return {
      label: t(`documentForm.label.${field}`),
      chosen,
      onReload: reload,
      issue: textOf(field, issues[field]),
      hint: inTrash ? t('documentForm.linkInTrash') : null,
      disabled,
    };
  };
  const contactField = linkField(
    'contactId',
    choices.contacts.kind === 'read' ? choices.contacts.entries.map(({ id }) => id) : null,
  );
  const roomField = linkField(
    'roomId',
    choices.rooms.kind === 'read'
      ? choices.rooms.entries.flatMap(({ rooms }) => rooms.map(({ id }) => id))
      : null,
  );
  const deviceField = linkField(
    'deviceId',
    devices.kind === 'read' ? devices.entries.map(({ device }) => device.id) : null,
  );
  const chosenDevice = entriesOf(devices).find(({ device }) => device.id === input.deviceId);
  const otherRoom = chosenDevice !== undefined && chosenDevice.device.roomId !== input.roomId;
  const otherRoomText = otherRoom ? textOf('roomId', { code: 'otherRoom' }) : null;
  // Stored like this (the device moved meanwhile), it stops no other change, so it is only a hint.
  const assignmentChanged = input.roomId !== initial.roomId || input.deviceId !== initial.deviceId;
  const roomIssue = roomField.issue ?? (assignmentChanged ? otherRoomText : null);
  const roomHint =
    otherRoomText ??
    roomField.hint ??
    (chosenDevice === undefined ? null : t('documentForm.roomFromDevice'));

  const chooseYears = (years: string) => {
    const end = warrantyEnd(input.date, Number(years));
    if (end !== null) change({ warrantyUntil: textOfDay(end) });
    setYearsNeedDate(end === null);
  };
  const chosenYears = chosenWarrantyYears(input.date, input.warrantyUntil);
  const yearsIssue = yearsNeedDate
    ? t(
        input.date.trim() === ''
          ? 'documentForm.warrantyYears.noDate'
          : 'documentForm.warrantyYears.unusableDate',
      )
    : null;
  useAnnouncement(yearsNeedDate, yearsIssue);

  return (
    <>
      <Text>{t('documentForm.intro')}</Text>
      <FormTextField {...textField('title')} autoCapitalize="sentences" />
      <View style={formStyles.field}>
        <Text style={formStyles.label}>{t('documentForm.label.kind')}</Text>
        <OptionChoice
          label={t('documentForm.label.kind')}
          options={DOCUMENT_KINDS.map((kind) => ({ value: kind, name: t(`documentKind.${kind}`) }))}
          chosen={input.kind}
          onChoose={(kind) => change({ kind })}
          disabled={disabled}
        />
      </View>
      <ContactField
        {...contactField}
        read={choices.contacts}
        onChoose={chooseContact}
        onCreate={createContact}
      />
      {input.contactId === null ? (
        <FormTextField {...textField('vendor')} autoCapitalize="words" />
      ) : (
        <View style={formStyles.field}>
          <Text style={formStyles.label}>{t('documentForm.label.vendor')}</Text>
          <Text style={styles.vendor}>{input.vendor}</Text>
          <FieldNote text={t('documentForm.vendorFromContact')} kind="hint" />
        </View>
      )}
      <FormTextField {...valueField('date')} />
      <FormTextField {...valueField('amountCents')} />
      <FormTextField {...valueField('warrantyUntil')} />
      <View style={formStyles.field}>
        <Text style={formStyles.label}>{t('documentForm.warrantyYears.label')}</Text>
        <OptionChoice
          label={t('documentForm.warrantyYears.label')}
          options={WARRANTY_YEARS.map((years) => ({
            value: String(years),
            name: t('documentForm.warrantyYears.option', { number: format.number(years) }),
          }))}
          chosen={chosenYears === null ? null : String(chosenYears)}
          onChoose={chooseYears}
          issue={yearsIssue}
          disabled={disabled}
        />
        <FieldNote text={yearsIssue} kind="issue" />
      </View>
      <RoomField
        {...roomField}
        read={choices.rooms}
        onChoose={(roomId) => change({ roomId })}
        issue={roomIssue}
        hint={roomHint}
      />
      <DeviceField
        {...deviceField}
        read={devices}
        onChoose={chooseDevice}
        onCreate={createDevice}
      />
    </>
  );
}

/** The labels of the refused fields in the order of the form, or null without one. */
export function refusedFieldNames(issues: DocumentIssues, t: TFunction): string | null {
  const refused = DOCUMENT_FIELDS.filter((field) => issues[field] !== undefined);
  if (refused.length === 0) return null;
  return refused.map((field) => t(`documentForm.label.${field}`)).join(', ');
}

const styles = StyleSheet.create({
  vendor: { fontSize: 16, color: '#1A1A1A' },
});
