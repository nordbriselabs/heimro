/**
 * The onboarding's form "Zuhause anlegen" (spec "Core flows" → Onboarding, steps 2 and 5): a name
 * and a template, no account and no permission prompt. Shown by the property overview while no
 * property exists; after saving, the overview reads again and goes on with the first room
 * (`first-room-step.tsx`). An error keeps every input (`apps/heimro/CLAUDE.md` → "Error messages").
 */
import { DatabaseError, type EntityId } from '@nordbrise/home-core';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';

import { format } from '../../i18n/format';
import type { ReadyDataAccess } from '../../services/data-access/data-access';
import { ActionButton } from '../ui/action-button';
import { failureAnnouncement, SaveFailure, useAnnouncement } from '../ui/save-failure';
import { useSaveLock, type ShownOutcome } from '../ui/save-lock';
import {
  createPropertyWithTemplate,
  planNewProperty,
  type CreatePropertyOutcome,
  type NewPropertyIds,
} from './create-property';
import { nameIssueText } from './name-issue-message';
import {
  DEFAULT_PROPERTY_TEMPLATE,
  PROPERTY_TEMPLATES,
  templateFloorNameKeys,
  templateLabelKey,
  type PropertyTemplate,
} from './property-templates';

/** Android's minimum touch target, as in `ActionButton`. */
const MIN_TOUCH_TARGET = 48;

/**
 * What the form keeps across tries: the inputs and the IDs of the new Property. It lives above
 * the form, in the overview, because a failed read on "Neu laden" swaps the form for the read
 * error; when the form comes back, it starts from the draft, so a later save still uses the same
 * IDs and cannot create a second Property.
 */
export interface CreatePropertyDraft {
  readonly name: string;
  readonly template: PropertyTemplate;
  /** The IDs of the earlier tries; null before the first. */
  readonly ids: NewPropertyIds | null;
}

/** A mutable holder of the draft, such as a React ref: the form replaces `current` on every change. */
export interface CreatePropertyDraftHolder {
  current: CreatePropertyDraft;
}

/** The draft of a form nobody has touched yet. */
export const EMPTY_CREATE_PROPERTY_DRAFT: CreatePropertyDraft = Object.freeze({
  name: '',
  template: DEFAULT_PROPERTY_TEMPLATE,
  ids: null,
});

/** Props of `CreatePropertyForm`. */
export interface CreatePropertyFormProps {
  /** Where the Property is written; the overview hands over its own. */
  readonly access: ReadyDataAccess;
  /** Where the form keeps its inputs and IDs, so they outlive the form (see `CreatePropertyDraft`). */
  readonly draft: CreatePropertyDraftHolder;
  /**
   * Makes the overview read again: once the Property is saved, and on "Neu laden" after an
   * uncertain or repeated save. While it still finds no Property, the form stays with its inputs.
   * `propertyId` is the Property this form creates, whether or not it is stored; null before the
   * first try.
   */
  readonly reloadOverview: (propertyId: EntityId | null) => void;
}

/** The form; it keeps name, template and IDs across tries, so a retry never loses input. */
export function CreatePropertyForm({ access, draft, reloadOverview }: CreatePropertyFormProps) {
  const { t } = useTranslation();
  const [name, setName] = useState(draft.current.name);
  const [template, setTemplate] = useState<PropertyTemplate>(draft.current.template);
  const readOverviewAgain = () => reloadOverview(draft.current.ids?.propertyId ?? null);
  // Leaving is the overview reading again: once the Property is saved, it goes on without the form.
  const lock = useSaveLock<CreatePropertyOutcome>({
    leave: readOverviewAgain,
    opensRecheck: isAlreadySaved,
  });
  const { outcome, failure } = lock;

  const save = () => {
    if (!lock.mayWrite()) return;
    const floorNames = templateFloorNameKeys(template).map((key) => t(key));
    // The IDs come from the holder, not from state: a second tap before the next render must
    // already reuse them.
    const plan = planNewProperty(
      { previousIds: draft.current.ids, name, floorNames },
      access.newId,
    );
    draft.current = { ...draft.current, ids: plan.ids };
    const result = createPropertyWithTemplate(access.repositories, plan);
    lock.show(result);
    if (result.kind !== 'created') return;
    lock.leaveOnce();
    // Saved: a form shown again later is a new one and must not reuse these IDs.
    draft.current = EMPTY_CREATE_PROPERTY_DRAFT;
  };

  const changeName = (typed: string) => {
    setName(typed);
    draft.current = { ...draft.current, name: typed };
    // The issue was about the old text; it is checked again on the next save.
    if (outcome?.kind === 'invalid-name') lock.show(null);
  };

  const selectTemplate = (selected: PropertyTemplate) => {
    setTemplate(selected);
    draft.current = { ...draft.current, template: selected };
  };

  const reload = () => {
    // If the Property was not saved after all, the form stays: without the old message. A failed
    // read swaps the form for the overview's read error, so it never reaches the form.
    lock.show(null);
    readOverviewAgain();
  };

  const nameIssue =
    outcome?.kind === 'invalid-name'
      ? nameIssueText(outcome.issue, { t, formatNumber: format.number })
      : null;
  useAnnouncement(outcome, nameIssue ?? failureAnnouncement(failure, t));

  return (
    <ScrollView contentContainerStyle={styles.form} keyboardShouldPersistTaps="handled">
      <Text accessibilityRole="header" style={styles.title}>
        {t('onboarding.title')}
      </Text>
      <Text>{t('onboarding.intro')}</Text>

      <View style={styles.field}>
        <Text style={styles.label}>{t('onboarding.nameLabel')}</Text>
        <TextInput
          accessibilityLabel={t('onboarding.nameLabel')}
          placeholder={t('onboarding.namePlaceholder')}
          value={name}
          onChangeText={changeName}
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

      <View accessibilityRole="radiogroup" style={styles.field}>
        <Text style={styles.label}>{t('onboarding.templateLabel')}</Text>
        {PROPERTY_TEMPLATES.map((option) => (
          <TemplateOption
            key={option}
            template={option}
            selected={option === template}
            onSelect={() => selectTemplate(option)}
          />
        ))}
      </View>

      {failure === null ? null : <SaveFailure keys={failure} onRetry={save} onReload={reload} />}

      {lock.writesHidden ? null : <ActionButton label={t('onboarding.create')} onPress={save} />}
    </ScrollView>
  );
}

/** One template as a radio button: its label and the floors it creates. */
function TemplateOption({
  template,
  selected,
  onSelect,
}: {
  readonly template: PropertyTemplate;
  readonly selected: boolean;
  readonly onSelect: () => void;
}) {
  const { t } = useTranslation();
  const floorNames = templateFloorNameKeys(template).map((key) => t(key));
  const floors =
    floorNames.length === 0
      ? t('onboarding.emptyTemplateFloors')
      : t('onboarding.templateFloors', { names: floorNames.join(', ') });
  return (
    <Pressable
      accessibilityRole="radio"
      accessibilityState={{ checked: selected }}
      onPress={onSelect}
      style={[styles.option, selected ? styles.optionSelected : null]}
    >
      <Text style={styles.optionLabel}>{t(templateLabelKey(template))}</Text>
      <Text style={styles.optionFloors}>{floors}</Text>
    </Pressable>
  );
}

/**
 * Strategy of `useSaveLock`: only a try refused because its Property already exists (an earlier
 * try landed) holds saving back until "Neu laden" – saving again would only repeat the message.
 * After an uncertain commit saving stays open: the same IDs make a second Property impossible,
 * and the overview's read on "Neu laden" decides what is shown.
 */
function isAlreadySaved(outcome: ShownOutcome<CreatePropertyOutcome> | null): boolean {
  return (
    outcome?.kind === 'failed' &&
    outcome.error instanceof DatabaseError &&
    outcome.error.detail.code === 'entity-exists'
  );
}

const styles = StyleSheet.create({
  form: { padding: 24, gap: 20 },
  title: { fontSize: 24, fontWeight: 'bold' },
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
  option: {
    minHeight: MIN_TOUCH_TARGET,
    justifyContent: 'center',
    gap: 4,
    padding: 12,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: '#B0B7C3',
    backgroundColor: '#F4F6FA',
  },
  optionSelected: { borderColor: '#0B5CAD', borderWidth: 2, backgroundColor: '#DDE3EE' },
  optionLabel: { fontSize: 16, fontWeight: '500', color: '#1A1A1A' },
  optionFloors: { color: '#555555' },
});
