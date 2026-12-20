/**
 * The form of "Foto bearbeiten" (spec F2; #190): a Photo's optional, multi-line note and its stage.
 * An error keeps the input and says what now (`apps/heimro/CLAUDE.md` → "Error messages"); after a
 * save the screen is left, and the wall detail below reads again and shows the Photo in its new
 * stage. "Abbrechen" leaves without writing.
 */
import { PHOTO_STAGES, type Photo, type PhotoStage } from '@nordbrise/home-core';
import { useContext, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { HeaderHeightContext } from 'expo-router/react-navigation';
import {
  KeyboardAvoidingView,
  Platform,
  Pressable,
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
import type { PhotoRecheck, PhotoSaveOutcome } from './edit-photo';
import { noteIssueText, stageIssueText } from './photo-edit-issue';

/** Android's minimum touch target, as in `ActionButton`. */
const MIN_TOUCH_TARGET = 48;

/** Room for about four lines of note before the field scrolls. */
const NOTE_MIN_HEIGHT = 4 * 24;

/** What one save gets: the note as typed and the chosen stage. */
export interface PhotoEditInput {
  readonly note: string;
  readonly stage: PhotoStage;
}

/** Props of `EditPhotoForm`. */
export interface EditPhotoFormProps {
  /** The stored Photo; the fields start with its note and stage. */
  readonly photo: Pick<Photo, 'note' | 'stage'>;
  /** Saves the input; the same Photo on every try (`edit-photo.ts`). */
  readonly save: (input: PhotoEditInput) => PhotoSaveOutcome;
  /** "Neu laden": checks whether the stored Photo holds the input after an uncertain save. */
  readonly recheck: (input: PhotoEditInput) => PhotoRecheck;
  /** Leaves the screen, once: after a save, or when `recheck` finds it saved or gone. */
  readonly leave: () => void;
  /** "Abbrechen": leaves the screen without writing. */
  readonly cancel: () => void;
}

/** The form; it keeps the typed note and the chosen stage across tries. */
export function EditPhotoForm({ photo, save, recheck, leave, cancel }: EditPhotoFormProps) {
  const { t } = useTranslation();
  const [note, setNote] = useState(photo.note ?? '');
  const [stage, setStage] = useState<PhotoStage>(photo.stage);
  const lock = useSaveLock<PhotoSaveOutcome>({ leave });
  const { outcome, failure } = lock;

  const submit = () => {
    if (!lock.mayWrite()) return;
    const result = save({ note, stage });
    lock.show(result);
    if (result.kind === 'saved') lock.leaveOnce();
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

  const reload = () => lock.recheck(() => recheck({ note, stage }));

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
        <View
          accessibilityRole="radiogroup"
          accessibilityLabel={t('photoEdit.stageLabel')}
          style={styles.stages}
        >
          {PHOTO_STAGES.map((option) => (
            <StageOption
              key={option}
              label={t(`photoStage.${option}`)}
              selected={option === stage}
              onPress={() => chooseStage(option)}
            />
          ))}
        </View>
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

/** One stage to choose, as a radio button with its label. */
function StageOption({
  label,
  selected,
  onPress,
}: {
  readonly label: string;
  readonly selected: boolean;
  readonly onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="radio"
      accessibilityLabel={label}
      accessibilityState={{ checked: selected }}
      onPress={onPress}
      style={[styles.stage, selected ? styles.stageSelected : null]}
    >
      <View style={[styles.radio, selected ? styles.radioSelected : null]} />
      <Text style={styles.stageText}>{label}</Text>
    </Pressable>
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
  stages: { gap: 8 },
  stage: {
    minHeight: MIN_TOUCH_TARGET,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingHorizontal: 12,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: '#6B7280',
  },
  stageSelected: { borderColor: '#0B5CAD', borderWidth: 2, backgroundColor: '#EAF1FA' },
  radio: { width: 20, height: 20, borderRadius: 10, borderWidth: 2, borderColor: '#6B7280' },
  radioSelected: { borderColor: '#0B5CAD', borderWidth: 6 },
  stageText: { fontSize: 16, color: '#1A1A1A' },
});
