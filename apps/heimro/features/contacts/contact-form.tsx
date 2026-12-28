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
import { Text, View } from 'react-native';

import { format } from '../../i18n/format';
import { ActionButton } from '../ui/action-button';
import { FieldNote, formStyles, FormTextField, VERBATIM } from '../ui/form-text-field';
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
      <FormTextField {...textField('name')} autoCapitalize="words" />
      <FormTextField {...textField('company')} autoCapitalize="words" />
      <View style={formStyles.field}>
        <Text style={formStyles.label}>{t('contactForm.label.trade')}</Text>
        <TradeChoice
          label={t('contactForm.label.trade')}
          issue={issueText('trade')}
          trade={input.trade}
          onChoose={(trade) => change('trade', trade)}
        />
        <FieldNote text={issueText('trade')} kind="issue" />
      </View>
      <FormTextField {...openableField('phone')} {...VERBATIM} keyboardType="phone-pad" />
      <FormTextField {...openableField('email')} {...VERBATIM} keyboardType="email-address" />
      <FormTextField {...openableField('website')} {...VERBATIM} keyboardType="url" />
      {/* Multi-line (spec "Field types and conventions"): the return key adds a line. */}
      <FormTextField {...textField('note')} multiline />

      {failure === null ? null : (
        <SaveFailure
          keys={failure}
          onRetry={lock.recheckPending ? reload : submit}
          onReload={reload}
        />
      )}
      <FieldNote text={refusedText} kind="issue" />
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
