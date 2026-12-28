/**
 * Choosing one entry from a list that can be long, such as a room or a contact (#474), for the
 * forms of a device and a document. The field shows the choice; a tap opens the list below it, and
 * a tap on an entry closes it again. The rest of the form stays in place, so no input is lost.
 */
import type { EntityId } from '@nordbrise/home-core';
import { useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import { FieldNote, formStyles } from './form-text-field';
import { colors, fontSize, MIN_TOUCH_TARGET, radius, spacing } from './theme';

/** One entry. */
export interface Choice {
  readonly id: EntityId;
  readonly name: string;
}

/** Entries below a heading of their own, such as the rooms of a floor; null for none. */
export interface ChoiceGroup {
  readonly title: string | null;
  readonly choices: readonly Choice[];
}

/** Props of `ChoiceField`; every text is translated. */
export interface ChoiceFieldProps {
  readonly label: string;
  /** The entry that chooses nothing, such as "Kein Raum". */
  readonly none: string;
  /** One has to be chosen: `none` only says that none is yet, and is no entry. */
  readonly isRequired?: boolean;
  readonly groups: readonly ChoiceGroup[];
  readonly chosen: EntityId | null;
  readonly onChoose: (id: EntityId | null) => void;
  /** Why the choice was refused, or null. */
  readonly issue: string | null;
  /** What to know about the choice, or null; an issue comes first. */
  readonly hint?: string | null;
  /** Shown but not to be changed now, with its list closed, and a screen reader says so. */
  readonly disabled?: boolean;
  /**
   * Stands above the entries of the open list: a button for a new one, or why there are none.
   * `close` closes the list, for a button that leaves the form.
   */
  readonly children?: (close: () => void) => ReactNode;
}

/** The label with the choice, the list while it is open, and the issue or hint. */
export function ChoiceField({
  label,
  none,
  isRequired = false,
  groups,
  chosen,
  onChoose,
  issue,
  hint = null,
  disabled = false,
  children,
}: ChoiceFieldProps) {
  const { t } = useTranslation();
  const [wasOpened, setOpen] = useState(false);
  const open = wasOpened && !disabled;
  const known = groups
    .flatMap(({ title, choices }) =>
      choices.map(({ id, name }) => ({ id, name: fullName(name, title) })),
    )
    .find(({ id }) => id === chosen);
  // Not among the entries: in the trash meanwhile, or the entries could not be read.
  const chosenName = chosen === null ? none : (known?.name ?? t('choiceField.unavailable'));
  const choose = (id: EntityId | null) => {
    setOpen(false);
    onChoose(id);
  };
  const entry = (id: EntityId | null, name: string, group: string | null) => (
    <Entry
      key={id}
      name={name}
      spoken={fullName(name, group)}
      selected={id === chosen}
      onPress={() => choose(id)}
    />
  );
  return (
    <View style={formStyles.field}>
      <Text style={formStyles.label}>{label}</Text>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${label}: ${chosenName}`}
        accessibilityState={{ expanded: open, disabled }}
        accessibilityHint={issue ?? hint ?? undefined}
        disabled={disabled}
        onPress={() => setOpen(!open)}
        style={[
          styles.box,
          styles.chosen,
          issue === null ? null : styles.invalid,
          disabled ? formStyles.disabled : null,
        ]}
      >
        <Text style={styles.name}>{chosenName}</Text>
        {disabled ? null : (
          <Text style={styles.change}>{t(open ? 'choiceField.close' : 'choiceField.change')}</Text>
        )}
      </Pressable>
      {open ? (
        <View style={styles.list}>
          {children?.(() => setOpen(false))}
          <View accessibilityRole="radiogroup" accessibilityLabel={label} style={styles.list}>
            {isRequired ? null : entry(null, none, null)}
            {groups.map(({ title, choices }, index) => (
              // The groups have no identity of their own and hold no state.
              <View key={index} style={styles.list}>
                {title === null ? null : (
                  <Text accessibilityRole="header" style={styles.group}>
                    {title}
                  </Text>
                )}
                {choices.map(({ id, name }) => entry(id, name, title))}
              </View>
            ))}
          </View>
        </View>
      ) : null}
      <FieldNote text={issue} kind="issue" />
      <FieldNote text={issue === null ? hint : null} kind="hint" />
    </View>
  );
}

/** With its heading where that is out of sight: it tells two rooms "Bad" apart. */
function fullName(name: string, group: string | null): string {
  return group === null ? name : `${name}, ${group}`;
}

interface EntryProps {
  readonly name: string;
  readonly spoken: string;
  readonly selected: boolean;
  readonly onPress: () => void;
}

function Entry({ name, spoken, selected, onPress }: EntryProps) {
  return (
    <Pressable
      accessibilityRole="radio"
      accessibilityLabel={spoken}
      accessibilityState={{ checked: selected }}
      onPress={onPress}
      style={[styles.box, selected ? styles.selected : null]}
    >
      <Text style={[styles.name, selected ? styles.nameSelected : null]}>{name}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  box: {
    minHeight: MIN_TOUCH_TARGET,
    justifyContent: 'center',
    paddingHorizontal: spacing.inset,
    paddingVertical: spacing.related,
    borderRadius: radius.control,
    borderWidth: 1,
    borderColor: colors.controlBorder,
    backgroundColor: colors.background,
  },
  chosen: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.related,
  },
  invalid: { borderColor: colors.controlBorderInvalid, borderWidth: 2 },
  selected: {
    borderColor: colors.controlBorderSelected,
    borderWidth: 2,
    backgroundColor: colors.surface,
  },
  // Shrinks, so a long name wraps instead of pushing "Ändern" out of the field.
  name: { flexShrink: 1, fontSize: fontSize.entry, color: colors.text },
  // Bold as well, so the colour is never the only difference.
  nameSelected: { fontWeight: '600' },
  change: { fontSize: fontSize.detail, fontWeight: '600', color: colors.text },
  list: { gap: spacing.related },
  group: {
    marginTop: spacing.related,
    fontSize: fontSize.detail,
    fontWeight: '600',
    color: colors.textSecondary,
  },
});
