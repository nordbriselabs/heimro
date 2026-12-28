/**
 * The tools of the photo editor below the photo while setting the reference measure (#223): the
 * stored reference measure (or that there is none, or that it is broken), what the next tap does,
 * the field for the length in cm with its issue next to it, "Referenzmaß speichern", "Verwerfen",
 * and what a failed save says with its next step. The state lives in `useCalibration`; this only
 * shows it.
 */
import type { Calibration } from '@nordbrise/home-core';
import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';
import { StyleSheet, Text, TextInput, View } from 'react-native';

import { format } from '../../i18n/format';
import { ActionButton } from '../ui/action-button';
import { SaveFailure } from '../ui/save-failure';
import type { CalibrationEditing, CalibrationIssue } from './use-calibration';

/** The test ID of the length field. */
export const CALIBRATION_LENGTH_TEST_ID = 'photo-editor-calibration-length';

/** Props of `CalibrationTools`. */
export interface CalibrationToolsProps {
  readonly editing: CalibrationEditing;
  /** The stored reference measure, `'invalid'` if it is broken (ADR-0041 §6), or null for none. */
  readonly stored: Calibration | 'invalid' | null;
}

/** The tools for `editing`. */
export function CalibrationTools({ editing, stored }: CalibrationToolsProps) {
  const { t } = useTranslation();
  const { failure, issue } = editing;
  const lengthIssue = issue === null ? null : lengthIssueText(issue, t);
  const otherIssue = issue === null || lengthIssue !== null ? null : otherIssueText(issue, t);
  const saveAgain =
    editing.waiting && (editing.notSaved || failure?.action?.kind === 'manage-storage');

  return (
    <View style={styles.tools}>
      <Text accessibilityRole="header" style={styles.heading}>
        {t('photoEditor.calibrate.title')}
      </Text>
      <Text style={styles.text}>{storedText(stored, t)}</Text>
      {editing.waiting || editing.locked ? null : (
        <Text accessibilityLiveRegion="polite" style={styles.text}>
          {t(`photoEditor.calibrate.hint.${hintKey(editing.points.length)}`)}
        </Text>
      )}
      {otherIssue === null ? null : (
        <Text accessibilityLiveRegion="polite" style={styles.issue}>
          {otherIssue}
        </Text>
      )}
      <Text style={styles.label}>{t('photoEditor.calibrate.lengthLabel')}</Text>
      <TextInput
        testID={CALIBRATION_LENGTH_TEST_ID}
        accessibilityLabel={t('photoEditor.calibrate.lengthLabel')}
        value={editing.lengthText}
        onChangeText={editing.setLengthText}
        editable={!editing.waiting && !editing.locked}
        keyboardType="decimal-pad"
        placeholder={t('photoEditor.calibrate.lengthPlaceholder')}
        placeholderTextColor="#9CA3AF"
        style={styles.input}
      />
      {lengthIssue === null ? null : (
        <Text accessibilityLiveRegion="polite" style={styles.issue}>
          {lengthIssue}
        </Text>
      )}
      {failure === null ? null : (
        <SaveFailure keys={failure} onRetry={editing.retry} onReload={editing.reload} />
      )}
      {editing.notSaved ? (
        <Text accessibilityLiveRegion="polite" style={styles.text}>
          {t('photoEditor.calibrate.notSaved')}
        </Text>
      ) : null}
      <View style={styles.actions}>
        {editing.waiting || editing.locked ? null : (
          <ActionButton
            kind="secondary"
            label={t('photoEditor.calibrate.save')}
            onPress={editing.save}
          />
        )}
        {saveAgain ? (
          <ActionButton
            kind="secondary"
            label={t('photoEditor.calibrate.saveAgain')}
            onPress={editing.retry}
          />
        ) : null}
        {editing.canDiscard ? (
          <ActionButton
            kind="secondary"
            label={t('photoEditor.calibrate.discard')}
            onPress={editing.discard}
          />
        ) : null}
      </View>
    </View>
  );
}

function storedText(stored: CalibrationToolsProps['stored'], t: TFunction): string {
  if (stored === null) return t('photoEditor.calibrate.none');
  if (stored === 'invalid') return t('photoEditor.calibrate.invalid');
  return t('photoEditor.calibrate.current', { length: format.number(stored.realLengthCm) });
}

function hintKey(count: number): 'start' | 'end' | 'length' {
  if (count === 0) return 'start';
  return count === 1 ? 'end' : 'length';
}

/** The issue of the typed length, shown below the field; null for an issue about the points. */
function lengthIssueText(issue: CalibrationIssue, t: TFunction): string | null {
  switch (issue.kind) {
    case 'required':
    case 'invalid':
    case 'notPositive':
      return t(`photoEditor.calibrate.issue.${issue.kind}`);
    case 'outOfRange':
      return t('photoEditor.calibrate.issue.outOfRange', {
        min: format.number(issue.min),
        max: format.number(issue.max),
      });
    default:
      return null;
  }
}

/** The issue about the points, or one the user cannot fix by typing, shown below the hint. */
function otherIssueText(issue: CalibrationIssue, t: TFunction): string {
  switch (issue.kind) {
    case 'points':
    case 'samePoints':
      return t(`photoEditor.calibrate.issue.${issue.kind}`);
    default:
      return t('photoEditor.calibrate.issue.other');
  }
}

const LIGHT = '#ffffff';

const styles = StyleSheet.create({
  tools: { gap: 8 },
  heading: { color: LIGHT, fontWeight: 'bold' },
  label: { color: LIGHT, fontWeight: '600' },
  text: { color: LIGHT },
  // A light yellow, readable on black; the text says what is wrong, not the colour.
  issue: { color: '#FDE68A' },
  input: {
    minHeight: 44,
    color: LIGHT,
    borderWidth: 1,
    borderColor: '#9CA3AF',
    borderRadius: 8,
    paddingHorizontal: 10,
  },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
});
