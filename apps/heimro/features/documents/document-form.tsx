/**
 * The form of a document's details (spec F5, #475). Only the title is required. An error keeps the
 * input and says what now (`apps/heimro/CLAUDE.md` → "Error messages"). The form knows neither the
 * file nor where the values go: it hands them to `save`, so taking a photo or choosing a PDF can
 * use it before the first save. The room, the device and the contact are not in it yet, and saving
 * leaves them as they are.
 */
import { DOCUMENT_KINDS } from '@nordbrise/home-core';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { StyleSheet, Text, View } from 'react-native';

import { format } from '../../i18n/format';
import { ActionButton } from '../ui/action-button';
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
import {
  DOCUMENT_FIELDS,
  typedValueIssue,
  type DocumentField,
  type DocumentFormInput,
  type DocumentIssue,
  type DocumentIssues,
  type DocumentRecheck,
  type DocumentSaveOutcome,
  type DocumentTextField,
  type TypedValueField,
} from './save-document';

/** Props of `DocumentForm`. */
export interface DocumentFormProps {
  /** What the form starts with. */
  readonly initial: DocumentFormInput;
  /** Whether a contact is linked: the vendor then is its name, shown but not typed. */
  readonly vendorFromContact: boolean;
  /** Stores the input; the same document on every try, so a retry is always safe. */
  readonly save: (input: DocumentFormInput) => DocumentSaveOutcome;
  /** "Neu laden" after an uncertain save: whether the input is stored. */
  readonly recheck: (input: DocumentFormInput) => DocumentRecheck;
  /** Called once after saving; the caller leaves the form. */
  readonly onSaved: () => void;
}

/** The form; it keeps the input across tries, so a retry never loses any. */
export function DocumentForm({
  initial: start,
  vendorFromContact,
  save,
  recheck,
  onSaved,
}: DocumentFormProps) {
  const { t } = useTranslation();
  const [initial] = useState(start);
  const [input, setInput] = useState(initial);
  // A day or amount is checked once the user is done with it: each is unreadable at first.
  const [due, setDue] = useState<ReadonlySet<DocumentField>>(new Set());
  const lock = useSaveLock<DocumentSaveOutcome>({
    leave: () => {
      allowLeaving();
      onSaved();
    },
  });
  const { outcome, failure } = lock;
  const allowLeaving = useDiscardChanges({
    changed: DOCUMENT_FIELDS.some((field) => input[field] !== initial[field]),
    maybeSaved: lock.recheckPending,
  });

  const submit = () => {
    if (!lock.mayWrite()) return;
    const result = save(input);
    lock.show(result);
    if (result.kind === 'saved') lock.leaveOnce();
  };
  const reload = () => lock.recheck(() => recheck(input));

  const change = <Field extends DocumentField>(field: Field, value: DocumentFormInput[Field]) => {
    setInput((previous) => ({ ...previous, [field]: value }));
    setDue((previous) => new Set([...previous].filter((other) => other !== field)));
    // An issue was about the old value; it is checked again on the next save.
    if (outcome?.kind !== 'invalid') return;
    const others = Object.entries(outcome.issues).filter(
      ([other, { code }]) => other !== field && !(field === 'date' && code === 'beforeDay'),
    );
    lock.show(others.length === 0 ? null : { kind: 'invalid', issues: Object.fromEntries(others) });
  };

  const issues: DocumentIssues = outcome?.kind === 'invalid' ? outcome.issues : {};
  const textOf = (field: DocumentField, issue: DocumentIssue | null | undefined): string | null =>
    issue === null || issue === undefined ? null : documentIssueText(field, issue, { t, format });
  /** What every text field gets. */
  const textField = (field: DocumentTextField) => ({
    label: t(`documentForm.label.${field}`),
    value: input[field],
    onChange: (typed: string) => change(field, typed),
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
          onChoose={(kind) => change('kind', kind)}
        />
      </View>
      {vendorFromContact ? (
        <View style={formStyles.field}>
          <Text style={formStyles.label}>{t('documentForm.label.vendor')}</Text>
          <Text style={styles.vendor}>{input.vendor}</Text>
          <FieldNote text={t('documentForm.vendorFromContact')} kind="hint" />
        </View>
      ) : (
        <FormTextField {...textField('vendor')} autoCapitalize="words" />
      )}
      <FormTextField {...valueField('date')} />
      <FormTextField {...valueField('amountCents')} />
      <FormTextField {...valueField('warrantyUntil')} />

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

const styles = StyleSheet.create({
  vendor: { fontSize: 16, color: '#1A1A1A' },
});
