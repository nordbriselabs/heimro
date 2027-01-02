/**
 * The form of "Raum anlegen" and "Raum umbenennen" (spec "Screens and navigation": Edit
 * floor/room; F1 point 3), of "Geschoss anlegen" and "Geschoss umbenennen" (F1 point 2), and of
 * "Wand anlegen" (F1 point 4), since Floors, Rooms and Walls share the name rule and the way a
 * save is checked: a name field and, when creating, name suggestions that save with one tap. An
 * error keeps the input and says what now (`apps/heimro/CLAUDE.md` → "Error messages"); after a
 * save the screen is left, and the screen below reads again (`useReloadOnReturn`). Other ways out of
 * these screens ask before they drop a changed name (`useDiscardChanges`, #756). The onboarding's
 * step "Erster Raum" shows the form too and never asks (`RoomNameFormProps.readStored`).
 */
import type { ValidationIssue } from '@nordbrise/home-core';
import type { ParseKeys } from 'i18next';
import { useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { StyleSheet, Text, TextInput, View } from 'react-native';

import { ActionButton } from '../ui/action-button';
import { KeyboardAwareScroll } from '../ui/keyboard-aware-scroll';
import {
  failureAnnouncement,
  NotSavedNotice,
  SaveFailure,
  useAnnouncement,
} from '../ui/save-failure';
import { useSaveLock } from '../ui/save-lock';
import { SuggestionChips } from '../ui/suggestion-chips';
import { useDiscardChanges } from '../ui/use-discard-changes';
import { useStoredInput } from '../ui/use-stored-input';
import type { RoomRecheck, RoomSaveOutcome } from './save-room';

/** Android's minimum touch target, as in `ActionButton`. */
const MIN_TOUCH_TARGET = 48;

/** The field compared with what is stored. */
const NAME_FIELDS = ['name'] as const;

/** The label of the name field: the one of the screen that shows the form. */
type NameLabelKey = Extract<
  ParseKeys,
  | 'roomCreate.nameLabel'
  | 'roomRename.nameLabel'
  | 'floorCreate.nameLabel'
  | 'floorRename.nameLabel'
  | 'wallCreate.nameLabel'
>;

/** The label of the save button: the one of the screen that shows the form. */
type SaveLabelKey = Extract<
  ParseKeys,
  | 'roomCreate.save'
  | 'roomRename.save'
  | 'floorCreate.save'
  | 'floorRename.save'
  | 'wallCreate.save'
>;

/** What the form says when "Neu laden" found that what is stored differs from the input. */
type NotSavedKey = Extract<ParseKeys, 'roomName.notSaved' | 'roomName.notCreated'>;

/** Names that save with one tap, for a screen that creates a Room, Floor or Wall. */
export interface NameSuggestions {
  /** The names, already translated, in the order they are offered. */
  readonly names: readonly string[];
  /** What a tap on one does, already translated, for screen readers. */
  readonly hint: string;
}

/** Props of `RoomNameForm`. */
export interface RoomNameFormProps {
  /** The text above the form, already translated. */
  readonly intro: string;
  /**
   * What else to choose for the new entity, such as its Floor; stands below the intro. `isLocked`
   * while nothing may be saved: what is stored is open then, so the choice must not change.
   */
  readonly choice?: (isLocked: boolean) => ReactNode;
  /** The name the field starts with: empty when creating, the stored name when renaming. */
  readonly initialName: string;
  readonly nameLabel: NameLabelKey;
  readonly saveLabel: SaveLabelKey;
  /**
   * The notice when "Neu laden" found `not-saved`: `roomName.notCreated` for a new Room, which is
   * not stored, `roomName.notSaved` (the default) for a rename, where another name is stored. Only
   * the Rooms' rechecks find that; those of Floors and Walls stay without a notice.
   */
  readonly notSavedKey?: NotSavedKey;
  /** The suggested names and what a tap on one does; null or no names: no list. */
  readonly suggestions: NameSuggestions | null;
  /**
   * Strategy: the text next to the field for a refused name, translated; Rooms, Floors and Walls
   * give different examples of a good name.
   */
  readonly nameIssueText: (issue: ValidationIssue<'name'>) => string;
  /** Saves `name`; the same entity on every try (`save-room.ts`). */
  readonly save: (name: string) => RoomSaveOutcome;
  /**
   * "Neu laden": checks the stored state after an uncertain or refused save, against `name` as
   * typed now.
   */
  readonly recheck: (name: string) => RoomRecheck;
  /**
   * The name stored now, or null if nobody can say (`readStoredName`); read after a save that did
   * not succeed, so the question before leaving knows whether input would go. `never-asks` for the
   * onboarding's step: it is part of the overview, not a page to go back from, and "Überspringen"
   * says what it does.
   */
  readonly readStored: (() => string | null) | 'never-asks';
  /** Leaves the screen, once: after a save, or when `recheck` says so. */
  readonly leave: () => void;
}

/** The form; it keeps the typed name across tries, so a retry never loses input. */
export function RoomNameForm({
  intro,
  choice,
  initialName,
  nameLabel,
  saveLabel,
  notSavedKey = 'roomName.notSaved',
  suggestions,
  nameIssueText,
  save,
  recheck,
  readStored,
  leave,
}: RoomNameFormProps) {
  const { t } = useTranslation();
  const [name, setName] = useState(initialName);
  const stored = useStoredInput({
    start: { name: initialName },
    fields: NAME_FIELDS,
    read: () => {
      const storedName = readStored === 'never-asks' ? null : readStored();
      return storedName === null ? null : { name: storedName };
    },
  });
  const lock = useSaveLock<RoomSaveOutcome>({
    leave: () => {
      allowLeaving();
      leave();
    },
  });
  const { outcome, failure } = lock;
  const allowLeaving = useDiscardChanges({
    changed: readStored !== 'never-asks' && (lock.maybeSaved || stored.differsFrom({ name })),
    maybeSaved: lock.maybeSaved,
  });

  const submit = (typed: string) => {
    if (!lock.mayWrite()) return;
    const result = save(typed);
    lock.show(result);
    if (result.kind === 'saved') lock.leaveOnce();
    else stored.readAgain();
  };

  const pickSuggestion = (suggestion: string) => {
    // In the field too, so an error keeps the suggestion as input for the retry.
    setName(suggestion);
    submit(suggestion);
  };

  const changeName = (typed: string) => {
    setName(typed);
    // The issue was about the old text; it is checked again on the next save.
    if (outcome?.kind === 'invalid-name') lock.show(null);
  };

  const reload = () =>
    lock.recheck(() => {
      const checked = recheck(name);
      if (checked.kind === 'not-saved' || checked.kind === 'stay') stored.readAgain();
      return checked;
    });

  // Button, suggestions and keyboard follow one rule (`useSaveLock`), so no path saves while
  // "Neu laden" or a restart is the step.
  const writesHidden = lock.writesHidden;
  const nameIssue = outcome?.kind === 'invalid-name' ? nameIssueText(outcome.issue) : null;
  const notSavedText =
    outcome?.kind === 'not-saved' ? t(notSavedKey, { save: t(saveLabel) }) : null;
  useAnnouncement(outcome, nameIssue ?? failureAnnouncement(failure, t) ?? notSavedText);

  return (
    <KeyboardAwareScroll>
      <Text>{intro}</Text>

      {choice?.(writesHidden)}

      {suggestions === null || suggestions.names.length === 0 || writesHidden ? null : (
        <View style={styles.field}>
          <Text style={styles.label}>{t('roomCreate.suggestionsLabel')}</Text>
          <SuggestionChips
            names={suggestions.names}
            hint={suggestions.hint}
            onPick={pickSuggestion}
          />
        </View>
      )}

      <View style={styles.field}>
        <Text style={styles.label}>{t(nameLabel)}</Text>
        <TextInput
          accessibilityLabel={t(nameLabel)}
          value={name}
          onChangeText={changeName}
          onSubmitEditing={() => submit(name)}
          returnKeyType="done"
          // A screen reader reads the issue with the field, so the field itself says what is wrong.
          accessibilityHint={nameIssue ?? undefined}
          style={[styles.input, nameIssue === null ? null : styles.inputInvalid]}
        />
        {nameIssue === null ? null : (
          <Text accessibilityLiveRegion="polite" style={styles.issue}>
            {nameIssue}
          </Text>
        )}
      </View>

      {failure === null ? null : (
        <SaveFailure
          keys={failure}
          onRetry={lock.recheckPending ? reload : () => submit(name)}
          onReload={reload}
        />
      )}

      <NotSavedNotice text={notSavedText} />

      {writesHidden ? null : <ActionButton label={t(saveLabel)} onPress={() => submit(name)} />}
    </KeyboardAwareScroll>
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
    borderColor: '#6B7280',
    fontSize: 16,
    color: '#1A1A1A',
  },
  inputInvalid: { borderColor: '#B3261E', borderWidth: 2 },
  issue: { color: '#B3261E' },
});
