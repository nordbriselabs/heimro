/**
 * The calm note of ADR-0026 §4 (#167): "N Dateien bleiben vorerst auf dem Gerät, deine Einträge
 * sind gelöscht." It is no error – nothing needs doing – so it has no button and no error colours.
 * The trash shows it after "Endgültig löschen" or "Papierkorb leeren" (#285) left files; the trash
 * and the More tab show the pending count – the automatic purge's, and that of a "Papierkorb
 * leeren" whose note nobody saw – once, on their next visit (`usePendingKeptFiles`).
 */
import { useFocusEffect } from 'expo-router';
import { useCallback, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { StyleSheet, Text, View } from 'react-native';

import { format } from '../../i18n/format';

/** The note for `count` files, or nothing for 0 (or a count that is no integer ≥ 1). */
export function KeptFilesNote({ count }: { readonly count: number }) {
  const { t } = useTranslation();
  if (!Number.isSafeInteger(count) || count < 1) return null;
  return (
    <View style={styles.note} accessibilityLiveRegion="polite">
      <Text style={styles.text}>
        {t('keptFiles.note', { count, number: format.number(count) })}
      </Text>
    </View>
  );
}

/**
 * The count to show and its setter. Every time the screen gets the focus, it takes the pending
 * count with `takePending` (which resets it), so the note shows once and is gone on the next
 * visit. Without `takePending` the count starts at 0. `takePending` must be stable.
 */
export function usePendingKeptFiles(
  takePending: (() => number) | undefined,
): readonly [number, (count: number) => void] {
  const [count, setCount] = useState(0);
  useFocusEffect(
    useCallback(() => {
      if (takePending !== undefined) setCount(takePending());
    }, [takePending]),
  );
  return [count, setCount];
}

/**
 * Returns `show`, which shows `count` with `setCount` while the user sees the screen. Otherwise –
 * the screen is closed, another one is in front, or `leaving` says one comes next – it hands the
 * count to `defer`, so the next visit shows it: a count set now would be gone by then
 * (`usePendingKeptFiles` sets it anew on every focus).
 */
export function useShowOrDeferKeptFiles(
  setCount: (count: number) => void,
  defer: ((count: number) => void) | undefined,
): (count: number, leaving: boolean) => void {
  const focused = useRef(false);
  useFocusEffect(
    useCallback(() => {
      focused.current = true;
      return () => {
        focused.current = false;
      };
    }, []),
  );
  return useCallback(
    (count: number, leaving: boolean) => {
      if (focused.current && !leaving) setCount(count);
      else defer?.(count);
    },
    [setCount, defer],
  );
}

const styles = StyleSheet.create({
  // Calm: the rows' quiet blue-grey, no warning colour.
  note: {
    padding: 12,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: '#B0B7C3',
    backgroundColor: '#F4F6FA',
  },
  // Above 6.8:1 on #F4F6FA, as the trash rows' secondary texts.
  text: { fontSize: 14, color: '#555555' },
});
