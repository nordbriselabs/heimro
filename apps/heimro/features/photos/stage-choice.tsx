/** Choosing a photo's stage (spec F2, `photo.stage`), in "Foto bearbeiten" and the save step. */
import { BUILDING_STAGES, type BuildingStage, type PhotoStage } from '@nordbrise/home-core';
import { useTranslation } from 'react-i18next';
import { Pressable, StyleSheet, Text, View } from 'react-native';

/** Android's minimum touch target, as in `ActionButton`. */
const MIN_TOUCH_TARGET = 48;

/** Props of `StageChoice`. */
export interface StageChoiceProps {
  /** The name of the whole group for a screen reader. */
  readonly label: string;
  readonly stage: PhotoStage;
  readonly onChoose: (stage: BuildingStage) => void;
  /** Shows the choice without letting it change. */
  readonly disabled?: boolean;
}

/** One radio button per building stage; `label` is never a choice (ADR-0062 §4). */
export function StageChoice({ label, stage, onChoose, disabled = false }: StageChoiceProps) {
  const { t } = useTranslation();
  return (
    <View accessibilityRole="radiogroup" accessibilityLabel={label} style={styles.stages}>
      {BUILDING_STAGES.map((option) => {
        const selected = option === stage;
        const name = t(`photoStage.${option}`);
        return (
          <Pressable
            key={option}
            accessibilityRole="radio"
            accessibilityLabel={name}
            accessibilityState={{ checked: selected, disabled }}
            disabled={disabled}
            onPress={() => onChoose(option)}
            style={[styles.stage, selected ? styles.stageSelected : null]}
          >
            <View style={[styles.radio, selected ? styles.radioSelected : null]} />
            <Text style={styles.stageText}>{name}</Text>
          </Pressable>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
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
