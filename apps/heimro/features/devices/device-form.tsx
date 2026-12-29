/**
 * The form of a device (spec F5, #474), for a new one and for changing a stored one. Only the name
 * is required. An error keeps the input and says what now (`apps/heimro/CLAUDE.md` → "Error
 * messages"), also when the device, its home, the room or the contact was deleted meanwhile: after
 * restoring it from the trash the user saves the same input again. The form does not leave its
 * screen: it hands the stored device to `onSaved`.
 */
import type { Device, EntityId } from '@nordbrise/home-core';
import { useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Text } from 'react-native';

import { format } from '../../i18n/format';
import type { Repositories } from '../../services/data-access/guarded-repositories';
import { useNewContactRequest } from '../contacts/new-contact-request';
import { useLinkChoices, type LinkChoices } from '../documents/link-choices';
import { ContactField, RoomField } from '../documents/link-fields';
import { ActionButton } from '../ui/action-button';
import { FieldNote, FormTextField, VERBATIM } from '../ui/form-text-field';
import { KeyboardAwareScroll } from '../ui/keyboard-aware-scroll';
import {
  failureAnnouncement,
  NotSavedNotice,
  SaveFailure,
  useAnnouncement,
} from '../ui/save-failure';
import { useSaveLock } from '../ui/save-lock';
import { useDiscardChanges } from '../ui/use-discard-changes';
import { deviceIssueText } from './device-field-text';
import {
  DEVICE_FIELDS,
  deviceFormInput,
  installedAtIssue,
  readStoredInput,
  recheckDevice,
  saveDevice,
  type DeviceField,
  type DeviceFormInput,
  type DeviceIssues,
  type DeviceSaveOutcome,
  type DeviceTarget,
  type DeviceTextField,
} from './save-device';

/** Props of `DeviceForm`. */
export interface DeviceFormProps {
  /** The stored device to change; null for a new one. */
  readonly device: Device | null;
  /** The home whose rooms and contacts the form offers. */
  readonly propertyId: EntityId;
  /** Which device every try saves (`save-device.ts`). */
  readonly target: DeviceTarget;
  readonly repositories: Repositories;
  /** The room a new device starts with, if any. */
  readonly startRoomId?: EntityId | null;
  /** Gets the stored device, once; the caller leaves the form. */
  readonly onSaved: (device: Device) => void;
}

/** The form; it keeps the input across tries, so a retry never loses any. */
export function DeviceForm({
  device,
  propertyId,
  target,
  repositories,
  startRoomId = null,
  onSaved,
}: DeviceFormProps) {
  const { t } = useTranslation();
  const [input, setInput] = useState(() =>
    device === null ? { ...deviceFormInput(null), roomId: startRoomId } : deviceFormInput(device),
  );
  // What was last read as stored, as an uncertain save may have landed; null if nobody can say.
  const [stored, setStored] = useState<DeviceFormInput | null>(input);
  // The day is checked once the user is done with it: every day is unreadable at first.
  const [dayDue, setDayDue] = useState(false);
  const { choices, reload: reloadChoices } = useLinkChoices(repositories, propertyId);
  const savedDevice = useRef<Device | null>(null);
  const lock = useSaveLock<DeviceSaveOutcome>({
    leave: () => {
      allowLeaving();
      if (savedDevice.current !== null) onSaved(savedDevice.current);
    },
  });
  const { outcome, failure } = lock;
  const allowLeaving = useDiscardChanges({
    // Against what is stored, as in `document-form.tsx`: after an uncertain save that landed, the
    // input can be back at the start and still differ. While nobody knows, always ask.
    changed:
      lock.maybeSaved ||
      stored === null ||
      DEVICE_FIELDS.some((field) => input[field] !== stored[field]),
    maybeSaved: lock.maybeSaved,
  });

  const submit = () => {
    if (!lock.mayWrite()) return;
    const result = saveDevice(repositories, target, input);
    lock.show(result);
    if (result.kind === 'saved') {
      savedDevice.current = result.device;
      lock.leaveOnce();
      return;
    }
    setStored(readStoredInput(repositories, target));
    // A room or contact may be gone: offer only what is there.
    reloadChoices();
  };

  const recheck = () =>
    lock.recheck(() => {
      const checked = recheckDevice(repositories, target, input);
      if (checked.kind === 'saved') savedDevice.current = checked.device;
      if (checked.kind === 'not-saved') setStored(readStoredInput(repositories, target));
      return checked;
    });

  const change = <Field extends DeviceField>(field: Field, value: DeviceFormInput[Field]) => {
    setInput((previous) => ({ ...previous, [field]: value }));
    if (field === 'installedAt') setDayDue(false);
    // The issue was about the old value; it is checked again on the next save.
    if (outcome?.kind === 'invalid' && outcome.issues[field] !== undefined) {
      const { [field]: _fixed, ...rest } = outcome.issues;
      lock.show(Object.keys(rest).length === 0 ? null : { kind: 'invalid', issues: rest });
    }
  };
  const createContact = useNewContactRequest(propertyId, ({ id }) => change('contactId', id));

  const issues: DeviceIssues = outcome?.kind === 'invalid' ? outcome.issues : {};
  const issueText = (field: DeviceField): string | null => {
    const due = field === 'installedAt' && dayDue ? installedAtIssue(input.installedAt) : null;
    const issue = issues[field] ?? due;
    return issue === null ? null : deviceIssueText(field, issue, { t, format });
  };
  /** What every text field gets. */
  const textField = (field: DeviceTextField) => ({
    label: t(`deviceForm.label.${field}`),
    value: input[field],
    onChange: (typed: string) => change(field, typed),
    issue: issueText(field),
  });
  /** What the room and the contact get. */
  const linkField = (field: 'roomId' | 'contactId') => ({
    label: t(`deviceForm.label.${field}`),
    chosen: input[field],
    onChoose: (id: EntityId | null) => change(field, id),
    onReload: reloadChoices,
    issue: issueText(field),
  });

  const moves = device !== null && input.roomId !== device.roomId;
  const movedDocuments = useMemo(
    () => (moves ? countDocuments(repositories, device.id) : 0),
    // Counted again together with the choices, when the user comes back to the form.
    [moves, repositories, device, choices],
  );
  const movesText =
    movedDocuments === null
      ? t('deviceForm.movesDocuments.unknown')
      : movedDocuments > 0
        ? t('deviceForm.movesDocuments.known', {
            count: movedDocuments,
            number: format.number(movedDocuments),
          })
        : null;
  const keepsGoneContact =
    input.contactId !== null &&
    input.contactId === device?.contactId &&
    !offersContact(choices, input.contactId);

  // Next to the button too: the marked fields may have scrolled out of view.
  const refusedFields = DEVICE_FIELDS.filter((field) => issues[field] !== undefined);
  const refusedText =
    refusedFields.length === 0
      ? null
      : t('deviceForm.refused', {
          fields: refusedFields.map((field) => t(`deviceForm.label.${field}`)).join(', '),
        });
  const goneText = outcome?.kind === 'gone' ? t(`deviceForm.gone.${outcome.entity}`) : null;
  const notSavedText = outcome?.kind === 'not-saved' ? t('deviceForm.notSaved') : null;
  useAnnouncement(
    outcome,
    refusedText ?? goneText ?? failureAnnouncement(failure, t) ?? notSavedText,
  );

  return (
    <KeyboardAwareScroll>
      <Text>{t('deviceForm.intro')}</Text>
      <FormTextField {...textField('name')} autoCapitalize="sentences" />
      <FormTextField {...textField('manufacturer')} autoCapitalize="words" />
      <FormTextField {...textField('model')} {...VERBATIM} />
      <FormTextField {...textField('serialNumber')} {...VERBATIM} />
      <FormTextField
        {...textField('installedAt')}
        {...VERBATIM}
        // iOS only; Android's keyboards for numbers have no second point, so it shows the usual one.
        keyboardType="numbers-and-punctuation"
        hint={t('deviceForm.dayHint')}
        onBlur={() => setDayDue(true)}
      />
      <RoomField {...linkField('roomId')} read={choices.rooms} hint={movesText} />
      <ContactField
        {...linkField('contactId')}
        read={choices.contacts}
        hint={keepsGoneContact ? t('deviceForm.contactInTrash') : null}
        onCreate={createContact}
      />
      {/* Multi-line (spec "Field types and conventions"): the return key adds a line. */}
      <FormTextField {...textField('note')} multiline />

      {failure === null ? null : (
        <SaveFailure
          keys={failure}
          onRetry={lock.recheckPending ? recheck : submit}
          onReload={recheck}
        />
      )}
      <FieldNote text={refusedText ?? goneText} kind="issue" />
      <NotSavedNotice text={notSavedText} />

      {lock.writesHidden ? null : <ActionButton label={t('deviceForm.save')} onPress={submit} />}
    </KeyboardAwareScroll>
  );
}

/** How many documents move with the device, or null if they could not be read. */
function countDocuments(repositories: Repositories, deviceId: EntityId): number | null {
  try {
    return repositories.document.listByDevice(deviceId).length;
  } catch {
    return null;
  }
}

/** Whether `id` can be chosen; also true while the contacts could not be read, as nobody knows. */
function offersContact({ contacts }: LinkChoices, id: EntityId): boolean {
  return contacts.kind === 'failed' || contacts.entries.some((contact) => contact.id === id);
}
