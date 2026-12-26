/**
 * The save step of a new photo (#294): shows the Wall it goes to and the stage, and stores nothing
 * before "Speichern". A failure keeps the photo and the stage and says what now. It knows nothing of
 * where the photo came from, so the camera (#295) uses it as well.
 *
 * The stage is fixed once a save is open: a failed attempt may have stored the photo with it
 * (ADR-0058). It can be changed on the Wall's page after the save.
 */
import type { PhotoStage, Wall } from '@nordbrise/home-core';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ScrollView, StyleSheet, Text, View } from 'react-native';

import { format } from '../../i18n/format';
import type { ReadyDataAccess } from '../../services/data-access/data-access';
import { askWithAlert } from '../../services/dialog';
import type { ProcessedPhoto } from '../../services/photos/photo-pipeline';
import {
  photoSaveFailureMessage,
  type PhotoSaveAction,
} from '../../services/photos/photo-save-message';
import { announcementOf, MessageBox, type Message } from '../backup/message-box';
import { ActionButton } from '../ui/action-button';
import { useAnnouncement } from '../ui/save-failure';
import { useManageStorage } from '../ui/use-manage-storage';
import { PhotoProgress } from './photo-progress';
import { StageChoice } from './stage-choice';
import { useDiscardQuestion, type DiscardQuestion } from './use-discard-question';
import type { PhotoCaptureService } from './use-photo-capture';
import { usePhotoSave, type PhotoSaveView } from './use-photo-save';

/** The stage a new photo starts with. */
const DEFAULT_STAGE: PhotoStage = 'before_plaster';

/** Props of `SavePhotoStep`. */
export interface SavePhotoStepProps {
  readonly photo: ProcessedPhoto;
  readonly wall: Wall;
  /** The data access the Wall was read from. */
  readonly access: ReadyDataAccess;
  readonly service: Pick<PhotoCaptureService, 'openSave' | 'openStorageSettings'>;
  /** Leaves the step: the photo is stored, or the user gave it up. */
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

export function SavePhotoStep({ photo, wall, access, service, onClose }: SavePhotoStepProps) {
  const { t } = useTranslation();
  const [stage, setStage] = useState(DEFAULT_STAGE);
  const { view, save, end } = usePhotoSave({
    photo,
    wallId: wall.id,
    access,
    openSave: service.openSave,
    onSaved: onClose,
  });
  const manageStorage = useManageStorage(service.openStorageSettings, askWithAlert);

  const problem = view.kind === 'failed' ? view.problem : null;
  const text =
    problem === null ? null : photoSaveFailureMessage(problem, { t, formatNumber: format.number });
  // Without a retry the photo cannot be saved any more, and the message has said so.
  const isOver = text !== null && !text.actions.some(({ action }) => action === 'retry');
  const isStageFixed = view.kind === 'saving' || (view.kind === 'failed' && view.isStageFixed);
  const leave = useDiscardQuestion({
    about: isOver ? 'none' : lossOf(view),
    discard: () => {
      end();
      onClose();
    },
  });

  const handlers: Readonly<Record<PhotoSaveAction, (() => void) | null>> = {
    retry: () => save(stage),
    'manage-storage': manageStorage,
  };
  const message: Message | null =
    text === null
      ? null
      : {
          tone: 'error',
          title: text.title,
          lines: [text.message],
          buttons: text.actions.flatMap(({ action, label }) => {
            const onPress = handlers[action];
            return onPress === null ? [] : [{ key: action, label, onPress }];
          }),
        };
  useAnnouncement(view, announcementOf(message));

  return (
    <ScrollView style={styles.scroll} contentContainerStyle={styles.step}>
      <Text accessibilityRole="header" style={styles.title}>
        {t('photoSaveStep.title')}
      </Text>
      <Text style={styles.text}>{t('photoSaveStep.wall', { name: wall.name })}</Text>
      <View style={styles.field}>
        <Text style={styles.label}>{t('photoSaveStep.stageLabel')}</Text>
        <StageChoice
          label={t('photoSaveStep.stageLabel')}
          stage={stage}
          onChoose={setStage}
          disabled={isStageFixed || isOver}
        />
        <Text>{t('photoSaveStep.stageHint')}</Text>
      </View>
      {view.kind === 'saving' ? <PhotoProgress text={t('photoSaveStep.saving')} /> : null}
      {message === null ? null : <MessageBox message={message} />}
      {view.kind === 'choosing' ? (
        <ActionButton label={t('photoSaveStep.save')} onPress={() => save(stage)} />
      ) : null}
      <ActionButton
        label={isOver ? t('photoSaveStep.close') : t('photoSaveStep.cancel')}
        onPress={leave}
      />
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  scroll: { flex: 1 },
  step: { gap: 20, padding: 24 },
  title: { fontSize: 24, fontWeight: 'bold' },
  text: { fontSize: 16 },
  field: { gap: 8 },
  label: { fontSize: 16, fontWeight: '600' },
});
