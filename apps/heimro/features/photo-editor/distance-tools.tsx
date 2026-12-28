/**
 * The distances of the selected marking below the photo (#224): the stored ones in words, and
 * the input of a distance to the floor, the ceiling or a wall edge in centimetres. The state lives
 * in `useMarkingDistances`; this only shows it. Numbers are shown with `format.number` (ADR-0009).
 *
 * The list repeats what the photo shows next to the marking, so a screen reader, which does not
 * read the drawing layer, hears it too.
 */
import {
  MEASUREMENT_DISTANCE_MAX_CM,
  MEASUREMENT_REFERENCES,
  type Measurement,
} from '@nordbrise/home-core';
import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';
import { StyleSheet, Text, TextInput, View } from 'react-native';

import { format } from '../../i18n/format';
import { ActionButton } from '../ui/action-button';
import { SaveFailure } from '../ui/save-failure';
import { KindOption } from './drawing-tools';
import type { MarkingDistances } from './use-marking-distances';

/**
 * The number of a distance as shown on the photo and in the list: with "ca." for an estimate, which
 * only a transfer stores (F7, #257); a distance the user types in is none.
 */
export function distanceNumber(
  { distanceCm, isEstimated }: Pick<Measurement, 'distanceCm' | 'isEstimated'>,
  t: TFunction,
): string {
  const number = format.number(distanceCm);
  return isEstimated ? t('photoEditor.distance.estimated', { number }) : number;
}

/** Props of `DistanceTools`. */
export interface DistanceToolsProps {
  readonly distances: MarkingDistances;
  /** The shown distances of the selected marking (`latestByReference`). */
  readonly stored: readonly Measurement[];
  /** Whether no move or delete of the marking waits: only then may a distance be saved. */
  readonly enabled: boolean;
}

/** The distances of the selected marking and their input. */
export function DistanceTools({ distances, stored, enabled }: DistanceToolsProps) {
  const { t } = useTranslation();
  const open = enabled && distances.free;
  const problem =
    distances.problem === null
      ? null
      : t(`photoEditor.distance.problem.${distances.problem}`, {
          max: format.number(MEASUREMENT_DISTANCE_MAX_CM),
        });
  const inputLabel = t(`photoEditor.distance.inputLabel.${distances.reference}`);

  return (
    <View style={styles.tools}>
      <Text accessibilityRole="header" style={styles.heading}>
        {t('photoEditor.distance.title')}
      </Text>
      {stored.length === 0 ? (
        <Text style={styles.text}>{t('photoEditor.distance.none')}</Text>
      ) : (
        stored.map((measurement) => (
          <Text key={measurement.id} style={styles.text}>
            {t('photoEditor.distance.entry', {
              reference: t(`photoEditor.distance.reference.${measurement.reference}`),
              number: distanceNumber(measurement, t),
            })}
          </Text>
        ))
      )}
      <Text style={styles.label}>{t('photoEditor.distance.referenceLabel')}</Text>
      <View accessibilityRole="radiogroup" style={styles.options}>
        {MEASUREMENT_REFERENCES.map((reference) => (
          <KindOption
            key={reference}
            label={t(`photoEditor.distance.reference.${reference}`)}
            selected={distances.reference === reference}
            disabled={!open}
            onPress={() => distances.selectReference(reference)}
          />
        ))}
      </View>
      <Text style={styles.label}>{inputLabel}</Text>
      <TextInput
        accessibilityLabel={inputLabel}
        accessibilityHint={problem ?? undefined}
        value={distances.text}
        onChangeText={distances.changeText}
        onSubmitEditing={distances.save}
        editable={open}
        keyboardType="decimal-pad"
        returnKeyType="done"
        style={[styles.input, problem === null ? null : styles.inputInvalid]}
      />
      {problem === null ? null : (
        <Text accessibilityLiveRegion="polite" style={styles.issue}>
          {problem}
        </Text>
      )}
      {distances.failure === null ? null : (
        <SaveFailure
          keys={distances.failure}
          onRetry={distances.retry}
          onReload={distances.reload}
        />
      )}
      {!open ? null : (
        <View style={styles.actions}>
          <ActionButton
            kind="secondary"
            label={t('photoEditor.distance.save')}
            onPress={distances.save}
          />
        </View>
      )}
    </View>
  );
}

const LIGHT = '#ffffff';

const styles = StyleSheet.create({
  tools: { gap: 8 },
  heading: { color: LIGHT, fontWeight: 'bold' },
  label: { color: LIGHT, fontWeight: '600' },
  text: { color: LIGHT },
  options: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  input: {
    minHeight: 48,
    paddingHorizontal: 12,
    borderRadius: 8,
    borderWidth: 1,
    // Light on the black editor: a control's border needs 3:1 (WCAG 1.4.11).
    borderColor: '#9CA3AF',
    fontSize: 16,
    color: LIGHT,
  },
  // A light red that keeps 4.5:1 on black, unlike the forms' dark one.
  inputInvalid: { borderColor: '#FF8A80', borderWidth: 2 },
  issue: { color: '#FF8A80' },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
});
