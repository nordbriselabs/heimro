/**
 * The save step of a new photo (#294, #296): the Wall it goes to with its room, the stage, the date
 * and an optional note. Stores nothing of the photo before "Speichern". A failure keeps the photo and
 * the input and says what now. It knows nothing of where the photo came from, so the camera (#295)
 * uses it as well.
 *
 * While an attempt runs, and while one may have stored the photo with this input (ADR-0058), it
 * cannot be changed.
 */
import type { BuildingStage, EntityId, ValidationIssue, Wall } from '@nordbrise/home-core';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { StyleSheet, Text, View } from 'react-native';

import { format } from '../../i18n/format';
import type { ReadyDataAccess } from '../../services/data-access/data-access';
import { askWithAlert } from '../../services/dialog';
import type { ProcessedPhoto } from '../../services/photos/photo-pipeline';
import { photoSaveFailureMessage } from '../../services/photos/photo-save-message';
import { announcementOf, MessageBox } from '../backup/message-box';
import { ActionButton } from '../ui/action-button';
import { FieldNote, formStyles, FormTextField } from '../ui/form-text-field';
import { KeyboardAwareScroll } from '../ui/keyboard-aware-scroll';
import { useAnnouncement } from '../ui/save-failure';
import { useManageStorage } from '../ui/use-manage-storage';
import { noteIssueText } from './photo-edit-issue';
import { PhotoPreview } from './photo-preview';
import { PhotoProgress } from './photo-progress';
import { canRetrySave, saveFailureBox } from './save-failure-box';
import { StageChoice } from './stage-choice';
import { useDiscardQuestion, type DiscardQuestion } from './use-discard-question';
import type { PhotoCaptureService } from './use-photo-capture';
import { usePhotoSave, type PhotoSaveView } from './use-photo-save';
import { useWallChoice } from './use-wall-choice';
import { WallChoiceField } from './wall-choice-field';

/** The stage a new photo starts with. */
const DEFAULT_STAGE: BuildingStage = 'before_plaster';

/** Props of `SavePhotoStep`. */
export interface SavePhotoStepProps {
  readonly photo: ProcessedPhoto;
  /** The Wall the photo was taken for; null for the last used one. The user can choose another. */
  readonly wall: Wall | null;
  /** Without a `wall`: the Room whose Walls are offered in place of the last used Wall. */
  readonly inRoomId?: EntityId | null;
  /** Shows the photo: the step opened by itself, so the user does not know which one it is (#706). */
  readonly isPhotoShown?: boolean;
  /** The data access the Wall was read from. */
  readonly access: ReadyDataAccess;
  readonly service: Pick<PhotoCaptureService, 'openSave' | 'openStorageSettings'>;
  /** Called once: the photo is stored at the Wall `wallId`. */
  readonly onSaved: (wallId: EntityId) => void;
  /** The user gave the photo up, or it cannot be saved any more. */
  readonly onClose: () => void;
}

/** What a discard means now, while the photo can still be saved. */
function lossOf(view: PhotoSaveView): DiscardQuestion['about'] {
  switch (view.kind) {
    case 'choosing':
      return 'unsaved';
    case 'saving':
      return view.maybeSaved ? 'maybe-saved' : 'saving';
    case 'failed':
      return view.problem.maybeSaved === true ? 'maybe-saved' : 'unsaved';
  }
}

export function SavePhotoStep({
  photo,
  wall,
  inRoomId = null,
  isPhotoShown = false,
  access,
  service,
  onSaved,
  onClose,
}: SavePhotoStepProps) {
  const { t } = useTranslation();
  const [stage, setStage] = useState(DEFAULT_STAGE);
  const [note, setNote] = useState('');
  const [refusedNote, setRefusedNote] = useState<ValidationIssue<'note'> | null>(null);
  /** "Speichern" was tapped without a Wall, and none was chosen since. */
  const [isWallAsked, setIsWallAsked] = useState(false);
  const { view, save, mayEdit, wallChanged, confirmStored, end } = usePhotoSave({
    photo,
    access,
    openSave: service.openSave,
    onSaved,
    onNoteRefused: setRefusedNote,
  });
  const walls = useWallChoice(access, wall, inRoomId, mayEdit);
  const wallId = walls.choice.chosen?.id ?? null;
  // The Wall may be gone: show that, and offer only what is there.
  const { refresh } = walls;
  useEffect(() => {
    if (view.kind === 'failed') refresh();
  }, [view, refresh]);
  useEffect(() => {
    wallChanged();
    if (wallId !== null) setIsWallAsked(false);
  }, [wallId, wallChanged]);
  const manageStorage = useManageStorage(service.openStorageSettings, askWithAlert);

  const problem = view.kind === 'failed' ? view.problem : null;
  const text =
    problem === null ? null : photoSaveFailureMessage(problem, { t, formatNumber: format.number });
  const isOver = text !== null && !canRetrySave(text);
  const isInputFixed = problem?.maybeSaved === true;
  const isLocked = view.kind === 'saving' || isInputFixed || isOver;

  const submit = () => {
    setIsWallAsked(wallId === null);
    if (wallId !== null) save({ wallId, stage, note });
  };

  /** After an unclear attempt: tells the user that the photo is stored, instead of dropping it. */
  const settle = (): boolean => {
    const storedAt = confirmStored();
    if (storedAt === null) return false;
    void askWithAlert({
      title: t('photoSaveStep.storedTitle'),
      message: t('photoSaveStep.stored'),
      buttons: [{ choice: 'ok', label: t('photoSaveStep.storedOk'), style: 'default' }],
      dismissChoice: 'ok',
    });
    onSaved(storedAt);
    return true;
  };
  const leave = useDiscardQuestion({
    about: isOver ? 'none' : lossOf(view),
    settle,
    discard: () => {
      // The save may have ended unclear while the question was open.
      if (settle()) return;
      end();
      onClose();
    },
  });

  const message =
    text === null ? null : saveFailureBox(text, { retry: submit, 'manage-storage': manageStorage });
  useAnnouncement(view, announcementOf(message));
  const noteIssue =
    refusedNote === null ? null : noteIssueText(refusedNote, { t, formatNumber: format.number });
  const missingWall = isWallAsked && wallId === null ? t('photoSaveStep.wallMissing') : null;
  useAnnouncement(refusedNote, noteIssue);
  useAnnouncement(isWallAsked, missingWall);

  return (
    <View style={styles.frame}>
      <KeyboardAwareScroll>
        <Text accessibilityRole="header" style={styles.title}>
          {t('photoSaveStep.title')}
        </Text>
        {isPhotoShown ? (
          <PhotoPreview
            photo={photo.jpeg}
            label={t('photoSaveStep.preview')}
            failedText={t('photoSaveStep.previewFailed')}
          />
        ) : null}
        <WallChoiceField
          control={walls}
          disabled={isLocked}
          isGoneSaid={problem?.failure === 'target-missing'}
        />
        <View style={formStyles.field}>
          <Text style={formStyles.label}>{t('photoSaveStep.stageLabel')}</Text>
          <StageChoice
            label={t('photoSaveStep.stageLabel')}
            stage={stage}
            onChoose={setStage}
            disabled={isLocked}
          />
        </View>
        <Text>{t('photoSaveStep.takenAt', { date: format.date(photo.takenAt) })}</Text>
        <FormTextField
          label={t('photoEdit.noteLabel')}
          value={note}
          onChange={(typed) => {
            setNote(typed);
            setRefusedNote(null);
          }}
          issue={noteIssue}
          multiline
          disabled={isLocked}
        />
        {isOver ? null : (
          <FieldNote
            text={t(isInputFixed ? 'photoSaveStep.inputFixed' : 'photoSaveStep.editHint')}
            kind="hint"
          />
        )}
        {view.kind === 'saving' ? <PhotoProgress text={t('photoSaveStep.saving')} /> : null}
        {message === null ? null : <MessageBox message={message} />}
        <FieldNote text={missingWall} kind="issue" />
        {view.kind === 'choosing' ? (
          <ActionButton label={t('photoSaveStep.save')} onPress={submit} />
        ) : null}
        <ActionButton
          label={isOver ? t('photoSaveStep.close') : t('photoSaveStep.cancel')}
          onPress={leave}
        />
      </KeyboardAwareScroll>
    </View>
  );
}

const styles = StyleSheet.create({
  frame: { flex: 1, padding: 24 },
  title: { fontSize: 24, fontWeight: 'bold' },
});
