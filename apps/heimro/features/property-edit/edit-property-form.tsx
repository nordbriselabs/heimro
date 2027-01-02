/**
 * The form of "Zuhause bearbeiten" (spec F1 point 1; #317): the Property's name and its optional,
 * multi-line address. An error keeps the input and says what now (`apps/heimro/CLAUDE.md` →
 * "Error messages"); after a save the screen is left, and the overview below reads again
 * (`useReloadOnReturn`). Every way out but a save or a delete asks before it drops changed input
 * (`useDiscardChanges`, #756).
 */
import type { Property } from '@nordbrise/home-core';
import { useContext, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { HeaderHeightContext } from 'expo-router/react-navigation';
import {
  KeyboardAvoidingView,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';

import { format } from '../../i18n/format';
import { nameIssueText } from '../onboarding/name-issue-message';
import { ActionButton } from '../ui/action-button';
import {
  failureAnnouncement,
  NotSavedNotice,
  SaveFailure,
  useAnnouncement,
} from '../ui/save-failure';
import { useSaveLock } from '../ui/save-lock';
import { useDiscardChanges } from '../ui/use-discard-changes';
import { useStoredInput } from '../ui/use-stored-input';
import { addressIssueText } from './address-issue-message';
import {
  propertyEditInput,
  type PropertyEditInput,
  type PropertyRecheck,
  type PropertySaveOutcome,
} from './save-property';

/** Android's minimum touch target, as in `ActionButton`. */
const MIN_TOUCH_TARGET = 48;

/** Room for about four lines of address before the field scrolls. */
const ADDRESS_MIN_HEIGHT = 4 * 24;

/** Test IDs of the views that keep the form clear of the keyboard (`KeyboardAwareScroll`). */
export const KEYBOARD_AVOIDING_TEST_ID = 'property-edit-keyboard-avoiding';
export const FORM_SCROLL_TEST_ID = 'property-edit-form-scroll';

/** The fields compared with what is stored. */
const PROPERTY_EDIT_FIELDS = ['name', 'address'] as const;

/** Props of `EditPropertyForm`. */
export interface EditPropertyFormProps {
  /** The stored Property; the fields start with its name and address. */
  readonly property: Pick<Property, 'name' | 'address'>;
  /** Saves the input; the same Property on every try (`save-property.ts`). */
  readonly save: (input: PropertyEditInput) => PropertySaveOutcome;
  /** "Neu laden": checks whether the stored Property holds the input after an uncertain save. */
  readonly recheck: (input: PropertyEditInput) => PropertyRecheck;
  /** What is stored now, or null if nobody can say; read after a save that did not succeed. */
  readonly readStored: () => PropertyEditInput | null;
  /** Leaves the screen, once: after a save, or when `recheck` finds it saved. */
  readonly leave: () => void;
  /**
   * "Zuhause löschen" (#37): starts the delete flow with its dialog. Left out, the form shows no
   * such button. Hidden like "Speichern" while no write may follow. It gets `allowLeaving`, to call
   * before leaving once the Property is deleted: there is nothing left to save the input in.
   */
  readonly onDelete?: (allowLeaving: () => void) => void;
}

/** The form; it keeps the typed name and address across tries, so a retry never loses input. */
export function EditPropertyForm({
  property,
  save,
  recheck,
  readStored,
  leave,
  onDelete,
}: EditPropertyFormProps) {
  const { t } = useTranslation();
  const [start] = useState(() => propertyEditInput(property));
  const [name, setName] = useState(start.name);
  const [address, setAddress] = useState(start.address);
  const stored = useStoredInput({ start, fields: PROPERTY_EDIT_FIELDS, read: readStored });
  const lock = useSaveLock<PropertySaveOutcome>({
    leave: () => {
      allowLeaving();
      leave();
    },
  });
  const { outcome, failure } = lock;
  const allowLeaving = useDiscardChanges({
    changed: lock.maybeSaved || stored.differsFrom({ name, address }),
    maybeSaved: lock.maybeSaved,
  });

  const submit = () => {
    if (!lock.mayWrite()) return;
    const result = save({ name, address });
    lock.show(result);
    if (result.kind === 'saved') lock.leaveOnce();
    else stored.readAgain();
  };

  const changeName = (typed: string) => {
    setName(typed);
    // The issue was about the old text; it is checked again on the next save.
    if (outcome?.kind === 'invalid' && outcome.nameIssue !== null) {
      lock.show({ ...outcome, nameIssue: null });
    }
  };

  const changeAddress = (typed: string) => {
    setAddress(typed);
    if (outcome?.kind === 'invalid' && outcome.addressIssue !== null) {
      lock.show({ ...outcome, addressIssue: null });
    }
  };

  const reload = () =>
    lock.recheck(() => {
      const checked = recheck({ name, address });
      if (checked.kind === 'not-saved') stored.readAgain();
      return checked;
    });

  const issueDeps = { t, formatNumber: format.number };
  const nameIssue =
    outcome?.kind === 'invalid' && outcome.nameIssue !== null
      ? nameIssueText(outcome.nameIssue, issueDeps)
      : null;
  const addressIssue =
    outcome?.kind === 'invalid' && outcome.addressIssue !== null
      ? addressIssueText(outcome.addressIssue, issueDeps)
      : null;
  const notSavedText = outcome?.kind === 'not-saved' ? t('propertyEdit.notSaved') : null;
  useAnnouncement(
    outcome,
    nameIssue ?? addressIssue ?? failureAnnouncement(failure, t) ?? notSavedText,
  );

  return (
    <KeyboardAwareScroll>
      <Text>{t('propertyEdit.intro')}</Text>

      <View style={styles.field}>
        <Text style={styles.label}>{t('propertyEdit.nameLabel')}</Text>
        <TextInput
          accessibilityLabel={t('propertyEdit.nameLabel')}
          value={name}
          onChangeText={changeName}
          onSubmitEditing={submit}
          returnKeyType="done"
          // A screen reader reads the issue with the field, so the field itself says what is wrong.
          accessibilityHint={nameIssue ?? undefined}
          style={[styles.input, nameIssue === null ? null : styles.inputInvalid]}
        />
        <FieldIssue text={nameIssue} />
      </View>

      <View style={styles.field}>
        <Text style={styles.label}>{t('propertyEdit.addressLabel')}</Text>
        <TextInput
          accessibilityLabel={t('propertyEdit.addressLabel')}
          value={address}
          onChangeText={changeAddress}
          // Multi-line (spec "Field types and conventions"): the return key adds a line, it never
          // saves.
          multiline
          textAlignVertical="top"
          // The home address stays on the device (ADR-0003): no autofill hint, and Android Autofill
          // services are told not to offer or save it.
          autoComplete="off"
          importantForAutofill="no"
          accessibilityHint={addressIssue ?? undefined}
          style={[
            styles.input,
            styles.addressInput,
            addressIssue === null ? null : styles.inputInvalid,
          ]}
        />
        <FieldIssue text={addressIssue} />
      </View>

      {failure === null ? null : (
        <SaveFailure
          keys={failure}
          onRetry={lock.recheckPending ? reload : submit}
          onReload={reload}
        />
      )}

      <NotSavedNotice text={notSavedText} />

      {lock.writesHidden ? null : <ActionButton label={t('propertyEdit.save')} onPress={submit} />}

      {lock.writesHidden || onDelete === undefined ? null : (
        <ActionButton
          label={t('cascadeDelete.deleteProperty')}
          onPress={() => onDelete(allowLeaving)}
        />
      )}
    </KeyboardAwareScroll>
  );
}

/**
 * The scrolling form, kept clear of the keyboard so "Speichern" below the multi-line address stays
 * reachable. iOS: the ScrollView insets its content by the keyboard itself
 * (`automaticallyAdjustKeyboardInsets`). Android: the window does not shrink for the keyboard
 * (edge-to-edge), so a `KeyboardAvoidingView` pads the form; its offset is the header's height,
 * as it measures itself from below the header (Expo docs, "Keyboard handling"). Without a header,
 * as in tests, the offset is 0.
 */
function KeyboardAwareScroll({ children }: { readonly children: ReactNode }) {
  const headerHeight = useContext(HeaderHeightContext) ?? 0;
  const isIos = Platform.OS === 'ios';
  return (
    <KeyboardAvoidingView
      testID={KEYBOARD_AVOIDING_TEST_ID}
      style={styles.keyboard}
      behavior={isIos ? undefined : 'padding'}
      keyboardVerticalOffset={headerHeight}
    >
      <ScrollView
        testID={FORM_SCROLL_TEST_ID}
        style={styles.scroll}
        contentContainerStyle={styles.form}
        keyboardShouldPersistTaps="handled"
        automaticallyAdjustKeyboardInsets
        // `interactive` exists on iOS only; Android hides the keyboard when the form is dragged.
        keyboardDismissMode={isIos ? 'interactive' : 'on-drag'}
      >
        {children}
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

/** The issue under a field, or nothing. */
function FieldIssue({ text }: { readonly text: string | null }) {
  if (text === null) return null;
  return (
    <Text accessibilityLiveRegion="polite" style={styles.issue}>
      {text}
    </Text>
  );
}

const styles = StyleSheet.create({
  // The frame of `RouteEntityScreen` centres its content; the form takes the full width.
  keyboard: { alignSelf: 'stretch', flex: 1 },
  scroll: { flex: 1 },
  form: { gap: 20 },
  field: { gap: 8 },
  label: { fontSize: 16, fontWeight: '600' },
  input: {
    minHeight: MIN_TOUCH_TARGET,
    paddingHorizontal: 12,
    borderRadius: 8,
    borderWidth: 1,
    // 4.8:1 on white: a control's border needs 3:1 (WCAG 1.4.11).
    borderColor: '#6B7280',
    fontSize: 16,
    color: '#1A1A1A',
  },
  addressInput: { minHeight: ADDRESS_MIN_HEIGHT, paddingVertical: 12 },
  inputInvalid: { borderColor: '#B3261E', borderWidth: 2 },
  issue: { color: '#B3261E' },
});
