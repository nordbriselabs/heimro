/**
 * The tools of the photo editor below the photo (#220): the eight utilities and the shapes to
 * choose (line, polyline, point), for a point its label (#221), a hint what the next tap does,
 * "Fertig" for a polyline, "Verwerfen", and what a failed save says with its next step. The state
 * lives in `useStrokeDrawing`; this only shows it.
 *
 * Each utility is named with its label from `utilityType.*` next to its colour, so the colour is
 * never the only difference. Utility and shape are radio buttons for screen readers.
 */
import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import { format } from '../../i18n/format';
import { ActionButton } from '../ui/action-button';
import { SaveFailure } from '../ui/save-failure';
import { POINT_LABELS, POLYLINE_MAX_POINTS, STROKE_KINDS } from './stroke-drawing';
import type { StrokeDrawing } from './use-stroke-drawing';
import { UTILITY_COLORS, UTILITY_ORDER, type UtilityType } from './utility-colors';

/** The tools for `drawing`. */
export function DrawingTools({ drawing }: { readonly drawing: StrokeDrawing }) {
  const { t } = useTranslation();
  const { failure } = drawing;
  // "Erneut speichern" where no message button saves again: after "Neu laden" found the stroke
  // not stored, and after a full storage, whose message names the fix but has no button.
  const saveAgain =
    drawing.waiting && (drawing.notSaved || failure?.action?.kind === 'manage-storage');

  return (
    <View style={styles.tools}>
      <Text accessibilityRole="header" style={styles.heading}>
        {t('photoEditor.draw.title')}
      </Text>
      <Text style={styles.label}>{t('photoEditor.draw.utilityLabel')}</Text>
      <View accessibilityRole="radiogroup" style={styles.options}>
        {UTILITY_ORDER.map((utility) => (
          <UtilityOption
            key={utility}
            utility={utility}
            label={t(`utilityType.${utility}`)}
            selected={drawing.utility === utility}
            disabled={drawing.waiting}
            onPress={() => drawing.selectUtility(utility)}
          />
        ))}
      </View>
      <Text style={styles.label}>{t('photoEditor.draw.kindLabel')}</Text>
      <View accessibilityRole="radiogroup" style={styles.options}>
        {STROKE_KINDS.map((kind) => (
          <KindOption
            key={kind}
            label={t(`photoEditor.draw.kind.${kind}`)}
            selected={drawing.kind === kind}
            disabled={drawing.kind !== kind && !drawing.canSwitchTo(kind)}
            onPress={() => drawing.selectKind(kind)}
          />
        ))}
      </View>
      {drawing.kind === 'point' ? (
        <>
          <Text style={styles.label}>{t('photoEditor.draw.pointLabelLabel')}</Text>
          <View accessibilityRole="radiogroup" style={styles.options}>
            {POINT_LABELS.map((label) => (
              <KindOption
                key={label}
                label={t(`photoEditor.draw.pointLabel.${label}`)}
                selected={drawing.pointLabel === label}
                disabled={drawing.waiting}
                onPress={() => drawing.selectPointLabel(label)}
              />
            ))}
          </View>
        </>
      ) : null}
      {drawing.waiting || drawing.locked ? null : (
        <Text accessibilityLiveRegion="polite" style={styles.text}>
          {hintText(drawing, t)}
        </Text>
      )}
      {failure === null ? null : (
        <SaveFailure keys={failure} onRetry={drawing.retry} onReload={drawing.reload} />
      )}
      {drawing.notSaved ? (
        <Text accessibilityLiveRegion="polite" style={styles.text}>
          {t(
            drawing.kind === 'point'
              ? 'photoEditor.draw.notSavedPoint'
              : 'photoEditor.draw.notSaved',
          )}
        </Text>
      ) : null}
      <View style={styles.actions}>
        {drawing.kind === 'polyline' && !drawing.waiting && !drawing.locked ? (
          <ActionButton
            kind="secondary"
            label={t('photoEditor.draw.finish')}
            onPress={drawing.finish}
            disabled={!drawing.canFinish}
          />
        ) : null}
        {saveAgain ? (
          <ActionButton
            kind="secondary"
            label={t('photoEditor.draw.saveAgain')}
            onPress={drawing.retry}
          />
        ) : null}
        {drawing.canDiscard ? (
          <ActionButton
            kind="secondary"
            label={t('photoEditor.draw.discard')}
            onPress={drawing.discard}
          />
        ) : null}
      </View>
    </View>
  );
}

/** What the next tap on the photo does. */
function hintText(drawing: StrokeDrawing, t: TFunction): string {
  const count = drawing.points.length;
  if (drawing.utility === null) return t('photoEditor.draw.hint.chooseUtility');
  if (drawing.kind === 'point') {
    return drawing.pointLabel === null
      ? t('photoEditor.draw.hint.pointChooseLabel')
      : t('photoEditor.draw.hint.point');
  }
  if (drawing.kind === 'line') {
    return count === 0 ? t('photoEditor.draw.hint.lineStart') : t('photoEditor.draw.hint.lineEnd');
  }
  if (count === 0) return t('photoEditor.draw.hint.polylineStart');
  if (count >= POLYLINE_MAX_POINTS) {
    return t('photoEditor.draw.hint.polylineFull', { max: format.number(POLYLINE_MAX_POINTS) });
  }
  return t('photoEditor.draw.hint.polylineNext', { count, number: format.number(count) });
}

/** One utility to choose: its colour and its label, as a radio button. */
function UtilityOption({
  utility,
  label,
  selected,
  disabled,
  onPress,
}: {
  readonly utility: UtilityType;
  readonly label: string;
  readonly selected: boolean;
  readonly disabled: boolean;
  readonly onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="radio"
      accessibilityLabel={label}
      accessibilityState={{ checked: selected, disabled }}
      disabled={disabled}
      onPress={onPress}
      style={[styles.option, selected ? styles.optionSelected : null]}
    >
      <View
        style={[styles.swatch, { backgroundColor: UTILITY_COLORS[utility] }]}
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
      />
      <Text style={styles.text}>{label}</Text>
    </Pressable>
  );
}

/** One shape, one label of a point, or the editor's mode (#222), to choose, as a radio button. */
export function KindOption({
  label,
  selected,
  disabled,
  onPress,
}: {
  readonly label: string;
  readonly selected: boolean;
  readonly disabled: boolean;
  readonly onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="radio"
      accessibilityLabel={label}
      accessibilityState={{ checked: selected, disabled }}
      disabled={disabled}
      onPress={onPress}
      style={[
        styles.option,
        selected ? styles.optionSelected : null,
        disabled ? styles.optionDisabled : null,
      ]}
    >
      <Text style={styles.text}>{label}</Text>
    </Pressable>
  );
}

const LIGHT = '#ffffff';

const styles = StyleSheet.create({
  tools: { gap: 8 },
  heading: { color: LIGHT, fontWeight: 'bold' },
  label: { color: LIGHT, fontWeight: '600' },
  text: { color: LIGHT },
  options: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  option: {
    minHeight: 44,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 10,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: '#9CA3AF',
  },
  // A thick light border marks the choice, not the colour alone.
  optionSelected: { borderWidth: 3, borderColor: LIGHT },
  optionDisabled: { opacity: 0.5 },
  swatch: { width: 16, height: 16, borderRadius: 8, borderWidth: 1, borderColor: LIGHT },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
});
