/**
 * The form of a stored document's details (spec F5, #475). Only the title is required. An error
 * keeps the input and says what now (`apps/heimro/CLAUDE.md` → "Error messages"), also when a linked
 * contact, room or device was deleted meanwhile. The fields are `document-fields.tsx`; a document
 * that is not stored yet has a form of its own around them (`new-document-form.tsx`, #476).
 */
import { vendorOfContact, type Contact, type EntityId } from '@nordbrise/home-core';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import type { Repositories } from '../../services/data-access/guarded-repositories';
import { ActionButton } from '../ui/action-button';
import { FieldNote } from '../ui/form-text-field';
import { KeyboardAwareScroll } from '../ui/keyboard-aware-scroll';
import {
  failureAnnouncement,
  NotSavedNotice,
  SaveFailure,
  useAnnouncement,
} from '../ui/save-failure';
import { useSaveLock } from '../ui/save-lock';
import { useDiscardChanges } from '../ui/use-discard-changes';
import { DocumentFields, refusedFieldNames } from './document-fields';
import { useDocumentLinkChoices } from './link-choices';
import { entriesOf } from './link-fields';
import {
  DOCUMENT_FIELDS,
  issuesAfterChange,
  type DocumentFormInput,
  type DocumentIssues,
  type DocumentRecheck,
  type DocumentSaveOutcome,
} from './save-document';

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
  const links = useDocumentLinkChoices(repositories, propertyId);
  const { choices, reload: reloadChoices } = links;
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
    // An issue was about the old value; it is checked again on the next save.
    if (outcome?.kind !== 'invalid') return;
    const others = issuesAfterChange(outcome.issues, changes);
    lock.show(Object.keys(others).length === 0 ? null : { kind: 'invalid', issues: others });
  };

  const issues: DocumentIssues = outcome?.kind === 'invalid' ? outcome.issues : {};
  // Next to the button too: the marked fields may have scrolled out of view.
  const refusedFields = refusedFieldNames(issues, t);
  const refusedText =
    refusedFields === null ? null : t('documentForm.refused', { fields: refusedFields });
  const goneText = outcome?.kind === 'gone' ? t('documentForm.gone') : null;
  const notSavedText = outcome?.kind === 'not-saved' ? t('documentForm.notSaved') : null;
  useAnnouncement(
    outcome,
    refusedText ?? goneText ?? failureAnnouncement(failure, t) ?? notSavedText,
  );

  return (
    <KeyboardAwareScroll>
      <DocumentFields
        input={input}
        initial={initial}
        issues={issues}
        propertyId={propertyId}
        links={links}
        vendorOf={(contact) => vendorToStore(contact, stored)}
        onChange={change}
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
