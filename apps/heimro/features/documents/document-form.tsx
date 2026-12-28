/**
 * The form of a document's details (spec F5, #475). Only the title is required. An error keeps the
 * input and says what now (`apps/heimro/CLAUDE.md` → "Error messages"), also when a linked contact,
 * room or device was deleted meanwhile. The form knows neither the file nor where the values go: it
 * hands them to `save`, so taking a photo or choosing a PDF can use it before the first save.
 *
 * A chosen contact brings its name, which stays as a text once the link is removed. A chosen device
 * brings its room; another room next to it is explained at once and refused by `home-core`.
 */
import { DOCUMENT_KINDS, vendorOfContact, type Contact, type EntityId } from '@nordbrise/home-core';
import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { StyleSheet, Text, View } from 'react-native';

import { format } from '../../i18n/format';
import type { Repositories } from '../../services/data-access/guarded-repositories';
import { useNewContactRequest } from '../contacts/new-contact-request';
import { useNewDeviceRequest } from '../devices/new-device-request';
import { ActionButton } from '../ui/action-button';
import { textOfDay } from '../ui/day-text';
import { FieldNote, formStyles, FormTextField, VERBATIM } from '../ui/form-text-field';
import { KeyboardAwareScroll } from '../ui/keyboard-aware-scroll';
import { OptionChoice } from '../ui/option-choice';
import {
  failureAnnouncement,
  NotSavedNotice,
  SaveFailure,
  useAnnouncement,
} from '../ui/save-failure';
import { useSaveLock } from '../ui/save-lock';
import { useDiscardChanges } from '../ui/use-discard-changes';
import { documentIssueText } from './document-field-text';
import { readDeviceChoices, useLinkChoices } from './link-choices';
import { ContactField, DeviceField, entriesOf, RoomField } from './link-fields';
import {
  DOCUMENT_FIELDS,
  typedValueIssue,
  type DocumentField,
  type DocumentFormInput,
  type DocumentIssue,
  type DocumentIssues,
  type DocumentLinkField,
  type DocumentRecheck,
  type DocumentSaveOutcome,
  type DocumentTextField,
  type TypedValueField,
} from './save-document';
import { chosenWarrantyYears, WARRANTY_YEARS, warrantyEnd } from './warranty-end';

/** Props of `DocumentForm`. */
export interface DocumentFormProps {
  /** What the form starts with. */
  readonly initial: DocumentFormInput;
  /** The home whose contacts, rooms and devices the form offers. */
  readonly propertyId: EntityId;
  readonly repositories: Repositories;
  /** Stores the input; the same document on every try, so a retry is always safe. */
  readonly save: (input: DocumentFormInput) => DocumentSaveOutcome;
  /** "Neu laden" after an uncertain save: whether the input is stored. */
  readonly recheck: (input: DocumentFormInput) => DocumentRecheck;
  /** What is stored now, or null if nobody can say; read after a save that did not succeed. */
  readonly readStored: () => DocumentFormInput | null;
  /** Called once after saving; the caller leaves the form. */
  readonly onSaved: () => void;
}

/** The form; it keeps the input across tries, so a retry never loses any. */
export function DocumentForm({
  initial: start,
  propertyId,
  repositories,
  save,
  recheck,
  readStored,
  onSaved,
}: DocumentFormProps) {
  const { t } = useTranslation();
  const [initial] = useState(start);
  // The last known stored state: an uncertain save may have landed.
  const [stored, setStored] = useState(initial);
  // Whether the last read of what is stored gave a document; if not, `stored` may be outdated.
  const [storedKnown, setStoredKnown] = useState(true);
  const [input, setInput] = useState(initial);
  // A day or amount is checked once the user is done with it: each is unreadable at first.
  const [due, setDue] = useState<ReadonlySet<DocumentField>>(new Set());
  // A warranty was chosen in years while there was no date to count from.
  const [yearsNeedDate, setYearsNeedDate] = useState(false);
  const { choices, reload: reloadChoices } = useLinkChoices(repositories, propertyId);
  const devices = useMemo(
    () => readDeviceChoices(repositories, propertyId),
    // Read again together with the choices, when the user comes back to the form.
    [repositories, propertyId, choices],
  );
  const lock = useSaveLock<DocumentSaveOutcome>({
    leave: () => {
      allowLeaving();
      onSaved();
    },
  });
  const { outcome, failure } = lock;
  const allowLeaving = useDiscardChanges({
    // Against what is stored, not `initial`: an uncertain save may have landed, so the input can be
    // back at the start and still differ. While nobody knows what is stored, always ask.
    changed:
      lock.recheckPending ||
      !storedKnown ||
      DOCUMENT_FIELDS.some((field) => input[field] !== stored[field]),
    maybeSaved: lock.recheckPending,
  });

  const submit = () => {
    if (!lock.mayWrite()) return;
    const result = save(input);
    lock.show(result);
    if (result.kind === 'saved') lock.leaveOnce();
    else {
      showStoredVendor();
      // A contact, room or device may be gone: offer only what is there.
      reloadChoices();
    }
  };
  const reload = () =>
    lock.recheck(() => {
      const found = recheck(input);
      if (found.kind === 'not-saved') showStoredVendor();
      return found;
    });
  /**
   * Reads what is stored and shows the name the next save stores for the linked contact: it was
   * chosen by what was known then.
   */
  const showStoredVendor = () => {
    const found = readStored();
    const now = found ?? stored;
    setStored(now);
    setStoredKnown(found !== null);
    const contact = entriesOf(choices.contacts).find(({ id }) => id === input.contactId);
    if (contact !== undefined) {
      setInput((previous) => ({ ...previous, vendor: vendorToStore(contact, now) }));
    }
  };

  const change = (changes: Partial<DocumentFormInput>) => {
    setInput((previous) => ({ ...previous, ...changes }));
    setDue((previous) => new Set([...previous].filter((field) => !(field in changes))));
    if ('date' in changes) setYearsNeedDate(false);
    // An issue was about the old value; it is checked again on the next save.
    if (outcome?.kind !== 'invalid') return;
    const others = Object.entries(outcome.issues).filter(
      ([field, { code }]) =>
        !(field in changes) &&
        !('date' in changes && code === 'beforeDay') &&
        !('deviceId' in changes && code === 'otherRoom'),
    );
    lock.show(others.length === 0 ? null : { kind: 'invalid', issues: Object.fromEntries(others) });
  };

  const linkContact = (contact: Contact) =>
    change({ contactId: contact.id, vendor: vendorToStore(contact, stored) });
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
  const createDevice = useNewDeviceRequest(propertyId, ({ id, roomId }) =>
    change({ deviceId: id, roomId }),
  );

  const issues: DocumentIssues = outcome?.kind === 'invalid' ? outcome.issues : {};
  const textOf = (field: DocumentField, issue: DocumentIssue | null | undefined): string | null =>
    issue === null || issue === undefined ? null : documentIssueText(field, issue, { t, format });
  /** What every text field gets. */
  const textField = (field: DocumentTextField) => ({
    label: t(`documentForm.label.${field}`),
    value: input[field],
    onChange: (typed: string) => change({ [field]: typed } as Partial<DocumentFormInput>),
    issue: textOf(field, issues[field]),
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
      onReload: reloadChoices,
      issue: textOf(field, issues[field]),
      hint: inTrash ? t('documentForm.linkInTrash') : null,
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

  // Next to the button too: the marked fields may have scrolled out of view.
  const refusedFields = DOCUMENT_FIELDS.filter((field) => issues[field] !== undefined);
  const refusedText =
    refusedFields.length === 0
      ? null
      : t('documentForm.refused', {
          fields: refusedFields.map((field) => t(`documentForm.label.${field}`)).join(', '),
        });
  const goneText = outcome?.kind === 'gone' ? t('documentForm.gone') : null;
  const notSavedText = outcome?.kind === 'not-saved' ? t('documentForm.notSaved') : null;
  useAnnouncement(
    outcome,
    refusedText ?? goneText ?? failureAnnouncement(failure, t) ?? notSavedText,
  );

  return (
    <KeyboardAwareScroll>
      <Text>{t('documentForm.intro')}</Text>
      <FormTextField {...textField('title')} autoCapitalize="sentences" />
      <View style={formStyles.field}>
        <Text style={formStyles.label}>{t('documentForm.label.kind')}</Text>
        <OptionChoice
          label={t('documentForm.label.kind')}
          options={DOCUMENT_KINDS.map((kind) => ({ value: kind, name: t(`documentKind.${kind}`) }))}
          chosen={input.kind}
          onChoose={(kind) => change({ kind })}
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

      {failure === null ? null : (
        <SaveFailure
          keys={failure}
          onRetry={lock.recheckPending ? reload : submit}
          onReload={reload}
        />
      )}
      <FieldNote text={refusedText ?? goneText} kind="issue" />
      <NotSavedNotice text={notSavedText} />

      {lock.writesHidden ? null : <ActionButton label={t('documentForm.save')} onPress={submit} />}
    </KeyboardAwareScroll>
  );
}

/**
 * The name that saving `contact` stores next to it. A link that is `stored` already is not made
 * anew, so its name stays even if the contact changed; a new link takes the contact's name of today.
 */
function vendorToStore(contact: Contact, stored: DocumentFormInput): string {
  return contact.id === stored.contactId ? stored.vendor : vendorOfContact(contact);
}

const styles = StyleSheet.create({
  vendor: { fontSize: 16, color: '#1A1A1A' },
});
