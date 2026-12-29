/**
 * The form of a new document (#476, #477): the photo or the PDF, the fields of `document-fields.tsx`,
 * and the save of file and row together (`use-new-document-save.ts`). An error keeps the file and the
 * input and says what now; a PDF whose copy cannot be stored any more is picked again in place. While
 * an attempt runs, and while one may have stored the document with these details (`areDetailsFixed`,
 * ADR-0058), they cannot be changed. Leaving always asks first: the photo is nowhere else.
 */
import { vendorOfContact, type EntityId } from '@nordbrise/home-core';
import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Image, StyleSheet, Text, View } from 'react-native';

import type { VerifiedJpeg } from '../../domain/photos/verified-jpeg';
import { format } from '../../i18n/format';
import type { ReadyDataAccess } from '../../services/data-access/data-access';
import { askWithAlert } from '../../services/dialog';
import { documentSaveFailureMessage } from '../../services/documents/document-save-message';
import type { PickedPdf } from '../../services/documents/picked-pdf';
import { megabytesRoundedUp } from '../../services/storage-megabytes';
import { announcementOf, MessageBox } from '../backup/message-box';
import { PhotoProgress } from '../photos/photo-progress';
import { canPickAgain, canRetrySave, saveFailureBox } from '../photos/save-failure-box';
import { useDiscardQuestion, type DiscardQuestion } from '../photos/use-discard-question';
import type { PhotoCaptureDevice } from '../photos/use-photo-capture';
import { ActionButton } from '../ui/action-button';
import { FieldNote } from '../ui/form-text-field';
import { KeyboardAwareScroll } from '../ui/keyboard-aware-scroll';
import { useAnnouncement } from '../ui/save-failure';
import { colors, fontSize } from '../ui/theme';
import { useManageStorage } from '../ui/use-manage-storage';
import { DocumentFields, refusedFieldNames } from './document-fields';
import { jpegDataUri } from './jpeg-data-uri';
import { useDocumentLinkChoices } from './link-choices';
import { EMPTY_DOCUMENT_INPUT, linkIssues, readNewDocument } from './new-document';
import { PdfPickFailure } from './pdf-pick-failure';
import {
  issuesAfterChange,
  issuesByField,
  type DocumentFormInput,
  type DocumentIssues,
} from './save-document';
import {
  isMaybeSaved,
  useNewDocumentSave,
  type OpenNewDocumentSave,
} from './use-new-document-save';
import type { PickedPdfControl } from './use-picked-pdf';

/** A PDF as the form needs it: the file now, and the way to another one. */
export interface PickedPdfFile extends Pick<PickedPdfControl<unknown>, 'step' | 'pickAgain'> {
  readonly picked: PickedPdf;
}

/** Props of `NewDocumentForm`. */
export interface NewDocumentFormProps {
  readonly file: { readonly photo: VerifiedJpeg } | PickedPdfFile;
  readonly propertyId: EntityId;
  /** The room the form starts with, or null. */
  readonly startRoomId: EntityId | null;
  /** The data access the home was read from. */
  readonly access: ReadyDataAccess;
  readonly openSave: OpenNewDocumentSave;
  readonly openStorageSettings: PhotoCaptureDevice['openStorageSettings'];
  /** Called once: the document is stored. */
  readonly onSaved: () => void;
  /** The user gave the document up, or it cannot be saved any more. */
  readonly onClose: () => void;
}

const NO_ISSUES: DocumentIssues = Object.freeze({});

export function NewDocumentForm({
  file,
  propertyId,
  startRoomId,
  access,
  openSave,
  openStorageSettings,
  onSaved,
  onClose,
}: NewDocumentFormProps) {
  const { t } = useTranslation();
  const [input, setInput] = useState<DocumentFormInput>(() => ({
    ...EMPTY_DOCUMENT_INPUT,
    roomId: startRoomId,
  }));
  /** The fields the last try refused before anything was written. */
  const [refused, setRefused] = useState(NO_ISSUES);
  const links = useDocumentLinkChoices(access.repositories, propertyId);
  const pdf = 'picked' in file ? file : null;
  const { view, save, mayEdit, replacePdf, end } = useNewDocumentSave({
    file: 'picked' in file ? { picked: file.picked } : file,
    propertyId,
    access,
    openSave,
    onSaved,
    onInvalid: (issues) => setRefused(issuesByField(issues)),
  });
  // A contact, room or device may be gone: offer only what is there.
  const { reload } = links;
  useEffect(() => {
    if (view.kind === 'failed') reload();
  }, [view, reload]);
  const manageStorage = useManageStorage(openStorageSettings, askWithAlert);

  const problem = view.kind === 'failed' ? view.problem : null;
  const maybeSaved = isMaybeSaved(view);
  const text =
    problem === null
      ? null
      : documentSaveFailureMessage(problem, { t, formatNumber: format.number });
  const isOver = text !== null && !canRetrySave(text) && !canPickAgain(text);
  const picked = pdf?.picked ?? null;
  // Nothing can store the PDF any more, such as while a restore runs, so its copy need not wait in
  // the cache for "Schließen".
  useEffect(() => {
    if (isOver) picked?.release();
  }, [isOver, picked]);
  const areDetailsFixed = view.kind === 'failed' && view.areDetailsFixed;
  const isLocked = view.kind === 'saving' || areDetailsFixed || isOver;

  const change = (changes: Partial<DocumentFormInput>) => {
    // Also for a contact or device that "Neuer Kontakt" or "Neues Gerät" hands back late.
    if (!mayEdit()) return;
    setInput((previous) => ({ ...previous, ...changes }));
    setRefused((previous) => {
      const others = issuesAfterChange(previous, changes);
      // The same object if none went, so nothing is announced again.
      return Object.keys(others).length === Object.keys(previous).length ? previous : others;
    });
  };
  const submit = () => {
    const read = readNewDocument(input);
    // Fixed details are those of an earlier try: checked then, and used whatever is given now.
    const issues: DocumentIssues = areDetailsFixed
      ? NO_ISSUES
      : { ...linkIssues(input, links), ...(read.ok ? {} : read.issues) };
    setRefused(issues);
    if (read.ok && Object.keys(issues).length === 0) save(read.details);
  };

  const about = maybeSaved ? 'maybe-saved' : view.kind === 'saving' ? 'saving' : 'unsaved';
  const leave = useDiscardQuestion({
    about: isOver ? 'none' : (about satisfies DiscardQuestion['about']),
    discard: () => {
      end();
      onClose();
    },
    texts: 'documentDiscard',
  });

  const isPicking = pdf?.step.kind === 'picking';
  const message =
    text === null
      ? null
      : saveFailureBox(text, {
          retry: submit,
          'manage-storage': manageStorage,
          'pick-again': pdf === null || isPicking ? null : () => pdf.pickAgain(replacePdf),
        });
  useAnnouncement(view, announcementOf(message));

  // The save says only that one of them is missing; the lists say which.
  const missing =
    problem?.failure === 'target-missing' && !isLocked ? linkIssues(input, links) : NO_ISSUES;
  const refusedFields = refusedFieldNames(refused, t);
  // Next to the button too: the marked fields may have scrolled out of view.
  const refusedText =
    refusedFields === null
      ? null
      : t(maybeSaved ? 'newDocument.refusedUnconfirmed' : 'documentForm.refused', {
          fields: refusedFields,
        });
  useAnnouncement(refused, refusedText);

  return (
    <View style={styles.frame}>
      <KeyboardAwareScroll>
        {'picked' in file ? (
          <Text accessibilityLiveRegion="polite" style={styles.pdf}>
            {t('newDocument.pdf', {
              megabytes: format.number(megabytesRoundedUp(file.picked.pdf.size)),
            })}
          </Text>
        ) : (
          <PhotoPreview photo={file.photo} />
        )}
        <DocumentFields
          input={input}
          initial={EMPTY_DOCUMENT_INPUT}
          issues={{ ...missing, ...refused }}
          propertyId={propertyId}
          links={links}
          vendorOf={vendorOfContact}
          onChange={change}
          disabled={isLocked}
        />
        {areDetailsFixed && !isOver ? (
          <FieldNote text={t('newDocument.detailsFixed')} kind="hint" />
        ) : null}
        {view.kind === 'saving' ? <PhotoProgress text={t('newDocument.saving')} /> : null}
        {message === null ? null : <MessageBox message={message} />}
        {isPicking ? <PhotoProgress text={t('newDocument.pickingPdf')} /> : null}
        {pdf?.step.kind === 'failed' || pdf?.step.kind === 'refused' ? (
          // Below the message of the save, which stays and has the button to pick again.
          <PdfPickFailure
            problem={pdf.step}
            pickAgain={null}
            openStorageSettings={openStorageSettings}
          />
        ) : null}
        <FieldNote text={refusedText} kind="issue" />
        {view.kind === 'editing' ? (
          <ActionButton label={t('documentForm.save')} onPress={submit} />
        ) : null}
        <ActionButton
          label={isOver ? t('newDocument.close') : t('newDocument.cancel')}
          onPress={leave}
        />
      </KeyboardAwareScroll>
    </View>
  );
}

/** The photo as it will be stored, from memory: it is in no file yet. */
function PhotoPreview({ photo }: { readonly photo: VerifiedJpeg }) {
  const { t } = useTranslation();
  const uri = useMemo(() => jpegDataUri(photo), [photo]);
  const [failed, setFailed] = useState(false);
  if (failed) return <Text>{t('newDocument.previewFailed')}</Text>;
  return (
    <Image
      source={{ uri }}
      style={styles.preview}
      resizeMode="contain"
      // Android: decodes only as many pixels as the preview needs.
      resizeMethod="resize"
      accessible
      accessibilityRole="image"
      accessibilityLabel={t('newDocument.preview')}
      accessibilityIgnoresInvertColors
      // The event can hold the URI, and with it the photo, so it goes nowhere.
      onError={() => setFailed(true)}
    />
  );
}

const styles = StyleSheet.create({
  frame: { flex: 1, padding: 24 },
  pdf: { fontSize: fontSize.entry, color: colors.text },
  preview: { alignSelf: 'stretch', height: 240, borderRadius: 8, backgroundColor: '#ECEEF1' },
});
