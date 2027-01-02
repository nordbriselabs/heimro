/**
 * The form of "Foto bearbeiten" (spec F2; #190): a Photo's optional, multi-line note and its stage.
 * An error keeps the input and says what now (`apps/heimro/CLAUDE.md` → "Error messages"); after a
 * save the screen is left, and the wall detail below reads again and shows the Photo in its new
 * stage. "Abbrechen" leaves without writing. Every way out but a save asks before it drops changed
 * input (`useDiscardChanges`, #756).
 */
import type { Photo, PhotoStage } from '@nordbrise/home-core';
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
import {
  photoEditInput,
  type PhotoEditInput,
  type PhotoRecheck,
  type PhotoSaveOutcome,
} from './edit-photo';
import { noteIssueText, stageIssueText } from './photo-edit-issue';
import { StageChoice } from './stage-choice';

/** Android's minimum touch target, as in `ActionButton`. */
const MIN_TOUCH_TARGET = 48;

/** Room for about four lines of note before the field scrolls. */
const NOTE_MIN_HEIGHT = 4 * 24;

/** The fields compared with what is stored. */
const PHOTO_EDIT_FIELDS = ['note', 'stage'] as const;

/** Props of `EditPhotoForm`. */
export interface EditPhotoFormProps {
  /** The stored Photo; the fields start with its note and stage. */
  readonly photo: Pick<Photo, 'note' | 'stage'>;
  /** Saves the input; the same Photo on every try (`edit-photo.ts`). */
  readonly save: (input: PhotoEditInput) => PhotoSaveOutcome;
  /** "Neu laden": checks whether the stored Photo holds the input after an uncertain save. */
  readonly recheck: (input: PhotoEditInput) => PhotoRecheck;
  /** What is stored now, or null if nobody can say; read after a save that did not succeed. */
  readonly readStored: () => PhotoEditInput | null;
  /** Leaves the screen, once: after a save, or when `recheck` finds it saved. */
  readonly leave: () => void;
  /** "Abbrechen": leaves the screen without writing; the form asks first if input would go. */
  readonly cancel: () => void;
}

/** The form; it keeps the typed note and the chosen stage across tries. */
export function EditPhotoForm({
  photo,
  save,
  recheck,
  readStored,
  leave,
  cancel,
}: EditPhotoFormProps) {
  const { t } = useTranslation();
  const [start] = useState(() => photoEditInput(photo));
  const [note, setNote] = useState(start.note);
  const [stage, setStage] = useState<PhotoStage>(start.stage);
  const stored = useStoredInput({ start, fields: PHOTO_EDIT_FIELDS, read: readStored });
  const lock = useSaveLock<PhotoSaveOutcome>({
    leave: () => {
      allowLeaving();
      leave();
    },
  });
  const { outcome, failure } = lock;
  const allowLeaving = useDiscardChanges({
    changed: lock.maybeSaved || stored.differsFrom({ note, stage }),
    maybeSaved: lock.maybeSaved,
  });

  const submit = () => {
    if (!lock.mayWrite()) return;
    const result = save({ note, stage });
    lock.show(result);
    if (result.kind === 'saved') lock.leaveOnce();
    else stored.readAgain();
  };

  const changeNote = (typed: string) => {
    setNote(typed);
    // The issue was about the old text; it is checked again on the next save.
    if (outcome?.kind === 'invalid' && outcome.noteIssue !== null) {
      lock.show({ ...outcome, noteIssue: null });
    }
  };

  const chooseStage = (chosen: PhotoStage) => {
    setStage(chosen);
    if (outcome?.kind === 'invalid' && outcome.stageIssue !== null) {
      lock.show({ ...outcome, stageIssue: null });
    }
  };

  const reload = () =>
    lock.recheck(() => {
      const checked = recheck({ note, stage });
      if (checked.kind === 'not-saved') stored.readAgain();
      return checked;
    });

  const issueDeps = { t, formatNumber: format.number };
  const noteIssue =
    outcome?.kind === 'invalid' && outcome.noteIssue !== null
      ? noteIssueText(outcome.noteIssue, issueDeps)
      : null;
  const stageIssue =
    outcome?.kind === 'invalid' && outcome.stageIssue !== null
      ? stageIssueText(outcome.stageIssue, issueDeps)
      : null;
  const notSavedText = outcome?.kind === 'not-saved' ? t('photoEdit.notSaved') : null;
  useAnnouncement(
    outcome,
    noteIssue ?? stageIssue ?? failureAnnouncement(failure, t) ?? notSavedText,
  );

  return (
    <KeyboardAwareScroll>
      <Text>{t('photoEdit.intro')}</Text>

      <View style={styles.field}>
        <Text style={styles.label}>{t('photoEdit.noteLabel')}</Text>
        <TextInput
          accessibilityLabel={t('photoEdit.noteLabel')}
          value={note}
          onChangeText={changeNote}
          // Multi-line (spec "Field types and conventions"): the return key adds a line.
          multiline
          textAlignVertical="top"
          // A screen reader reads the issue with the field, so the field itself says what is wrong.
          accessibilityHint={noteIssue ?? undefined}
          style={[styles.input, styles.noteInput, noteIssue === null ? null : styles.inputInvalid]}
        />
        <FieldIssue text={noteIssue} />
      </View>

      <View style={styles.field}>
        <Text style={styles.label}>{t('photoEdit.stageLabel')}</Text>
        <StageChoice label={t('photoEdit.stageLabel')} stage={stage} onChoose={chooseStage} />
        <FieldIssue text={stageIssue} />
      </View>

      {failure === null ? null : (
        <SaveFailure
          keys={failure}
          onRetry={lock.recheckPending ? reload : submit}
          onReload={reload}
        />
      )}

      <NotSavedNotice text={notSavedText} />

      {lock.writesHidden ? null : <ActionButton label={t('photoEdit.save')} onPress={submit} />}
      <ActionButton label={t('photoEdit.cancel')} onPress={cancel} />
    </KeyboardAwareScroll>
  );
}

/**
 * The scrolling form, kept clear of the keyboard as in "Zuhause bearbeiten"
 * (`edit-property-form.tsx`): iOS insets the ScrollView by itself, Android pads it with a
 * `KeyboardAvoidingView` offset by the header's height (0 without a header, as in tests).
 */
function KeyboardAwareScroll({ children }: { readonly children: ReactNode }) {
  const headerHeight = useContext(HeaderHeightContext) ?? 0;
  const isIos = Platform.OS === 'ios';
  return (
    <KeyboardAvoidingView
      style={styles.keyboard}
      behavior={isIos ? undefined : 'padding'}
      keyboardVerticalOffset={headerHeight}
    >
      <ScrollView
        style={styles.scroll}
        contentContainerStyle={styles.form}
        keyboardShouldPersistTaps="handled"
        automaticallyAdjustKeyboardInsets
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
  noteInput: { minHeight: NOTE_MIN_HEIGHT, paddingVertical: 12 },
  inputInvalid: { borderColor: '#B3261E', borderWidth: 2 },
  issue: { color: '#B3261E' },
});
