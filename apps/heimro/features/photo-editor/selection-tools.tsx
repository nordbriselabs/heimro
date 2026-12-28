/**
 * The tools of the photo editor below the photo while selecting (#222): what a tap does, which
 * marking is selected, "Markierung löschen" and "Auswahl aufheben", and what a failed move says
 * with its next step. The state lives in `useMarkingSelection`; this only shows it.
 *
 * The selected marking is named by its utility and shape in words, so its white outline on the
 * photo is never the only sign of the choice. A selected line or polyline also shows its
 * estimated length as "ca. X cm" when the photo has a reference measure (#223).
 */
import type { Annotation, Measurement } from '@nordbrise/home-core';
import { useTranslation } from 'react-i18next';
import { StyleSheet, Text, View } from 'react-native';

import { format } from '../../i18n/format';
import { ActionButton } from '../ui/action-button';
import { SaveFailure } from '../ui/save-failure';
import { DistanceTools } from './distance-tools';
import { roundedLengthCm } from './reference-length';
import type { MarkingDistances } from './use-marking-distances';
import type { MarkingSelection } from './use-marking-selection';

/** Props of `SelectionTools`. */
export interface SelectionToolsProps {
  readonly selection: MarkingSelection;
  /** The selected marking as shown, or null while none is selected. */
  readonly selected: Annotation | null;
  /**
   * The estimated length of the selected line or polyline in cm, not rounded (#223); null for a
   * point, without a selection, or without a usable reference measure: then no length is shown.
   */
  readonly lengthCm?: number | null;
  /** The distances input of the selected marking (#224). */
  readonly distances: MarkingDistances;
  /** The shown distances of the selected marking (`latestByReference`). */
  readonly stored: readonly Measurement[];
}

/**
 * The tools for `selection`, and the distances of the selected marking (#224). While a distance
 * waits for its save, the marking is neither deleted nor deselected.
 */
export function SelectionTools({
  selection,
  selected,
  lengthCm = null,
  distances,
  stored,
}: SelectionToolsProps) {
  const { t } = useTranslation();
  const names =
    selected === null
      ? null
      : {
          utility: t(`utilityType.${selected.utilityType}`),
          kind: t(`photoEditor.draw.kind.${selected.kind}`),
        };
  // The hint that the move is not stored, and "Verschieben verwerfen", only while that is known:
  // never after an uncertain save, whose only way out is "Neu laden".
  const { failure, free, canDiscard } = selection;

  return (
    <View style={styles.tools}>
      <Text accessibilityRole="header" style={styles.heading}>
        {t('photoEditor.select.title')}
      </Text>
      <Text accessibilityLiveRegion="polite" style={styles.text}>
        {names === null ? t('photoEditor.select.hint') : t('photoEditor.select.selected', names)}
      </Text>
      {selected === null || lengthCm === null ? null : (
        <Text style={styles.text}>
          {t('photoEditor.select.length', { length: format.number(roundedLengthCm(lengthCm)) })}
        </Text>
      )}
      {failure === null ? null : (
        <SaveFailure keys={failure} onRetry={selection.retry} onReload={selection.reload} />
      )}
      {canDiscard ? <Text style={styles.text}>{t('photoEditor.select.movePending')}</Text> : null}
      <View style={styles.actions}>
        {names === null || !free || !distances.free ? null : (
          <>
            <ActionButton
              kind="secondary"
              label={t('photoEditor.select.delete')}
              onPress={() => selection.deleteSelected(t('photoEditor.select.deleteName', names))}
            />
            <ActionButton
              kind="secondary"
              label={t('photoEditor.select.deselect')}
              onPress={() => selection.select(null)}
            />
          </>
        )}
        {!canDiscard ? null : (
          <ActionButton
            kind="secondary"
            label={t('photoEditor.select.discardMove')}
            onPress={selection.discardMove}
          />
        )}
      </View>
      {selected === null ? null : (
        <DistanceTools distances={distances} stored={stored} enabled={free} />
      )}
    </View>
  );
}

const LIGHT = '#ffffff';

const styles = StyleSheet.create({
  tools: { gap: 8 },
  heading: { color: LIGHT, fontWeight: 'bold' },
  text: { color: LIGHT },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
});
