/**
 * The form of a contact (spec F9, #472), for a new one and for changing a stored one. Name and
 * trade are required. An error keeps the input and says what now (`apps/heimro/CLAUDE.md` →
 * "Error messages"); a phone number, e-mail address or website the app cannot open later only gets
 * a hint. The form does not navigate: it hands the stored contact to `onSaved`, so another form
 * can open it for "Neuer Kontakt" and go on with that contact.
 */
import type { Contact } from '@nordbrise/home-core';
import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { StyleSheet, Text, TextInput, View, type TextInputProps } from 'react-native';

import { format } from '../../i18n/format';
import { ActionButton } from '../ui/action-button';
import { KeyboardAwareScroll } from '../ui/keyboard-aware-scroll';
import {
  failureAnnouncement,
  NotSavedNotice,
  SaveFailure,
  useAnnouncement,
} from '../ui/save-failure';
import { useSaveLock } from '../ui/save-lock';
import { useDiscardChanges } from '../ui/use-discard-changes';
import { contactIssueText, openHintText } from './contact-field-text';
import {
  CONTACT_FIELDS,
  type ContactField,
  type ContactFormInput,
  type ContactIssues,
  type ContactRecheck,
  type ContactSaveOutcome,
} from './save-contact';
import { TradeChoice } from './trade-choice';

/** Android's minimum touch target, as in `ActionButton`. */
const MIN_TOUCH_TARGET = 48;

/** Room for about four lines of note before the field scrolls. */
const NOTE_MIN_HEIGHT = 4 * 24;

/** Typed letter by letter: the keyboard changes nothing in an address or number. */
const VERBATIM = {
  autoCapitalize: 'none',
  autoCorrect: false,
  spellCheck: false,
} as const;

/** What a new contact starts with. */
const EMPTY_CONTACT: ContactFormInput = Object.freeze({
  name: '',
  company: '',
  trade: null,
  phone: '',
  email: '',
  website: '',
  note: '',
});

/** Props of `ContactForm`. */
export interface ContactFormProps {
  /** The stored contact to change; null for a new one. */
  readonly contact: Contact | null;
  /** Saves the input; the same contact on every try (`save-contact.ts`). */
  readonly save: (input: ContactFormInput) => ContactSaveOutcome;
  /** "Neu laden": checks whether the contact holds the input after an uncertain save. */
  readonly recheck: (input: ContactFormInput) => ContactRecheck;
  /** Gets the stored contact, once; the caller leaves the form. */
  readonly onSaved: (contact: Contact) => void;
  /** Called once if "Neu laden" finds the contact, or the home of a new one, gone. */
  readonly onGone: () => void;
}

/** The form; it keeps the input across tries, so a retry never loses any. */
export function ContactForm({ contact, save, recheck, onSaved, onGone }: ContactFormProps) {
  const { t } = useTranslation();
  const [initial] = useState(() => formInputOf(contact));
  const [input, setInput] = useState(initial);
  // The hints wait until the user is done with a field: every address looks wrong at first.
  const [hintsDue, setHintsDue] = useState<ReadonlySet<ContactField>>(
    new Set(contact === null ? [] : CONTACT_FIELDS),
  );
  const savedContact = useRef<Contact | null>(null);
  const lock = useSaveLock<ContactSaveOutcome>({
    leave: () => {
      allowLeaving();
      if (savedContact.current === null) onGone();
      else onSaved(savedContact.current);
    },
  });
  const { outcome, failure } = lock;
  const allowLeaving = useDiscardChanges({
    changed: CONTACT_FIELDS.some((field) => input[field] !== initial[field]),
    maybeSaved: lock.recheckPending,
  });

  const submit = () => {
    if (!lock.mayWrite()) return;
    setHintsDue(new Set(CONTACT_FIELDS));
    const result = save(input);
    lock.show(result);
    if (result.kind !== 'saved') return;
    savedContact.current = result.contact;
    lock.leaveOnce();
  };

  const reload = () =>
    lock.recheck(() => {
      const checked = recheck(input);
      if (checked.kind === 'saved') savedContact.current = checked.contact;
      return checked;
    });

  const change = <Field extends ContactField>(field: Field, value: ContactFormInput[Field]) => {
    setInput((previous) => ({ ...previous, [field]: value }));
    // The issue was about the old value; it is checked again on the next save.
    if (outcome?.kind === 'invalid' && outcome.issues[field] !== undefined) {
      const { [field]: _fixed, ...issues } = outcome.issues;
      lock.show(Object.keys(issues).length === 0 ? null : { kind: 'invalid', issues });
    }
  };

  const issues: ContactIssues = outcome?.kind === 'invalid' ? outcome.issues : {};
  const issueText = (field: ContactField): string | null => {
    const issue = issues[field];
    return issue === undefined
      ? null
      : contactIssueText(field, issue, { t, formatNumber: format.number });
  };
  /** What every text field gets. */
  const textField = (field: Exclude<ContactField, 'trade'>) => ({
    label: t(`contactForm.label.${field}`),
    value: input[field],
    onChange: (typed: string) => change(field, typed),
    issue: issueText(field),
  });
  /** What a field gets in addition that the app opens later. */
  const openableField = (field: 'phone' | 'email' | 'website') => ({
    ...textField(field),
    hint: hintsDue.has(field) ? openHintText(field, input[field], t) : null,
    onBlur: () => setHintsDue((previous) => new Set(previous).add(field)),
  });

  // Next to the button too: the marked fields may have scrolled out of view.
  const refusedFields = CONTACT_FIELDS.filter((field) => issues[field] !== undefined);
  const refusedText =
    refusedFields.length === 0
      ? null
      : t('contactForm.refused', {
          fields: refusedFields.map((field) => t(`contactForm.label.${field}`)).join(', '),
        });
  const notSavedText = outcome?.kind === 'not-saved' ? t('contactForm.notSaved') : null;
  useAnnouncement(outcome, refusedText ?? failureAnnouncement(failure, t) ?? notSavedText);

  return (
    <KeyboardAwareScroll>
      <Text>{t('contactForm.intro')}</Text>
      <ContactTextField {...textField('name')} autoCapitalize="words" />
      <ContactTextField {...textField('company')} autoCapitalize="words" />
      <View style={styles.field}>
        <Text style={styles.label}>{t('contactForm.label.trade')}</Text>
        <TradeChoice
          label={t('contactForm.label.trade')}
          issue={issueText('trade')}
          trade={input.trade}
          onChoose={(trade) => change('trade', trade)}
        />
        <FieldNote text={issueText('trade')} style={styles.issue} />
      </View>
      <ContactTextField {...openableField('phone')} {...VERBATIM} keyboardType="phone-pad" />
      <ContactTextField {...openableField('email')} {...VERBATIM} keyboardType="email-address" />
      <ContactTextField {...openableField('website')} {...VERBATIM} keyboardType="url" />
      {/* Multi-line (spec "Field types and conventions"): the return key adds a line. */}
      <ContactTextField {...textField('note')} multiline />

      {failure === null ? null : (
        <SaveFailure
          keys={failure}
          onRetry={lock.recheckPending ? reload : submit}
          onReload={reload}
        />
      )}
      <FieldNote text={refusedText} style={styles.issue} />
      <NotSavedNotice text={notSavedText} />

      {lock.writesHidden ? null : <ActionButton label={t('contactForm.save')} onPress={submit} />}
    </KeyboardAwareScroll>
  );
}

/** The fields as the form shows them: an empty one for a value not given. */
function formInputOf(contact: Contact | null): ContactFormInput {
  if (contact === null) return EMPTY_CONTACT;
  return {
    name: contact.name,
    company: contact.company ?? '',
    trade: contact.trade,
    phone: contact.phone ?? '',
    email: contact.email ?? '',
    website: contact.website ?? '',
    note: contact.note ?? '',
  };
}

interface ContactTextFieldProps extends Pick<
  TextInputProps,
  'autoCapitalize' | 'autoCorrect' | 'spellCheck' | 'keyboardType' | 'multiline' | 'onBlur'
> {
  readonly label: string;
  readonly value: string;
  readonly onChange: (typed: string) => void;
  /** Why the value was refused, or null. */
  readonly issue: string | null;
  /** That the value is saved but cannot be opened later, or null; an issue comes first. */
  readonly hint?: string | null;
}

/** A label, its field, and the issue or hint below. */
function ContactTextField({
  label,
  value,
  onChange,
  issue,
  hint = null,
  multiline = false,
  ...keyboard
}: ContactTextFieldProps) {
  return (
    <View style={styles.field}>
      <Text style={styles.label}>{label}</Text>
      <TextInput
        {...keyboard}
        accessibilityLabel={label}
        value={value}
        onChangeText={onChange}
        multiline={multiline}
        textAlignVertical={multiline ? 'top' : undefined}
        // Someone else's data, which stays on the device (ADR-0003): Android Autofill services are
        // told not to offer or save it.
        autoComplete="off"
        importantForAutofill="no"
        // A screen reader reads the issue with the field, so the field itself says what is wrong.
        accessibilityHint={issue ?? hint ?? undefined}
        style={[
          styles.input,
          multiline ? styles.noteInput : null,
          issue === null ? null : styles.inputInvalid,
        ]}
      />
      <FieldNote text={issue} style={styles.issue} />
      <FieldNote text={issue === null ? hint : null} style={styles.hint} />
    </View>
  );
}

/** A text below a field or above the button, or nothing. */
function FieldNote({
  text,
  style,
}: {
  readonly text: string | null;
  readonly style: { readonly color: string };
}) {
  if (text === null) return null;
  return (
    <Text accessibilityLiveRegion="polite" style={style}>
      {text}
    </Text>
  );
}

const styles = StyleSheet.create({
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
  noteInput: { minHeight: NOTE_MIN_HEIGHT, paddingVertical: 12 },
  inputInvalid: { borderColor: '#B3261E', borderWidth: 2 },
  issue: { color: '#B3261E' },
  // Not red: the value is fine to save.
  hint: { color: '#555555' },
});
