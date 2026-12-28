/**
 * What the pages of a contact (#473), a device (#474) and a document (#475) are made of: the frame
 * with the name as heading, details that can be selected for copying, and sections with linked rows. A part that
 * could not be read explains itself in its place, so the rest of the page stays within reach.
 */
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { ScrollView, StyleSheet, Text, View } from 'react-native';

import { repositoryErrorKeys } from '../../services/data-access/repository-error-message';
import type { PartRead } from '../objects/part-read';
import { ActionButton } from '../ui/action-button';
import { RecordRowView, type OpenRow, type RecordRow } from './record-list';

/** The page below the frame of `RouteEntityScreen`: the name as heading, then its parts. */
export function DetailPage({
  name,
  children,
}: {
  readonly name: string;
  readonly children: ReactNode;
}) {
  return (
    <ScrollView style={styles.scroll} contentContainerStyle={styles.content}>
      <Text accessibilityRole="header" style={styles.name}>
        {name}
      </Text>
      {children}
    </ScrollView>
  );
}

/** A label with its value, which a long press selects for copying; nothing for an empty value. */
export function DetailField({
  label,
  value,
  children = null,
}: {
  readonly label: string;
  readonly value: string | null;
  readonly children?: ReactNode;
}) {
  if (value === null) return null;
  return (
    <View style={styles.field}>
      <Text style={styles.label}>{label}</Text>
      <Text selectable style={styles.value}>
        {value}
      </Text>
      {children}
    </View>
  );
}

/** A section with what is linked, or why it could not be read. */
export function LinkedPart<Value>({
  title,
  part,
  reload,
  children,
}: {
  readonly title: string;
  readonly part: PartRead<Value>;
  readonly reload: () => void;
  readonly children: (value: Value) => ReactNode;
}) {
  return (
    <View style={styles.section}>
      <Text accessibilityRole="header" style={styles.sectionTitle}>
        {title}
      </Text>
      {part.kind === 'failed' ? (
        <PartFailure error={part.error} onRetry={reload} />
      ) : (
        children(part.value)
      )}
    </View>
  );
}

/**
 * What is linked, such as a room, as a detail: nothing for none, or why it could not be read. With
 * `open`, a button below leads to its page.
 */
export function LinkedField<Value>({
  label,
  part,
  textOf,
  reload,
  open,
}: {
  readonly label: string;
  readonly part: PartRead<Value | null>;
  readonly textOf: (value: Value) => string;
  readonly reload: () => void;
  readonly open?: { readonly label: string; readonly onOpen: (value: Value) => void };
}) {
  if (part.kind === 'failed') {
    return (
      <LinkedPart title={label} part={part} reload={reload}>
        {() => null}
      </LinkedPart>
    );
  }
  const { value } = part;
  if (value === null) return null;
  return (
    <DetailField label={label} value={textOf(value)}>
      {open === undefined ? null : (
        <ActionButton label={open.label} onPress={() => open.onOpen(value)} />
      )}
    </DetailField>
  );
}

/** What went wrong and what now, with a retry where reading again can help. */
function PartFailure({
  error,
  onRetry,
}: {
  readonly error: unknown;
  readonly onRetry: () => void;
}) {
  const { t } = useTranslation();
  const { title, message, action } = repositoryErrorKeys(error);
  return (
    <>
      <Text style={styles.label}>{t(title)}</Text>
      <Text>{t(message)}</Text>
      {/* No read fails for lack of storage; should one anyhow, reading again is no fix. */}
      {action === null || action.kind === 'manage-storage' ? null : (
        <ActionButton label={t(action.label)} onPress={onRetry} />
      )}
    </>
  );
}

/** The rows, or the text for none; buttons only where there is a page to open (`open`). */
export function LinkedRows({
  rows,
  empty,
  open,
}: {
  readonly rows: readonly RecordRow[];
  readonly empty: string;
  readonly open?: OpenRow;
}) {
  if (rows.length === 0) return <Text style={styles.empty}>{empty}</Text>;
  return rows.map((row) => <RecordRowView key={row.id} row={row} open={open} />);
}

const styles = StyleSheet.create({
  // The frame of `RouteEntityScreen` centres its content; the page takes the full width.
  scroll: { alignSelf: 'stretch', flex: 1 },
  content: { gap: 20 },
  name: { fontSize: 24, fontWeight: 'bold' },
  field: { gap: 8 },
  label: { fontSize: 16, fontWeight: '600' },
  value: { fontSize: 16, color: '#1A1A1A' },
  section: { gap: 12 },
  sectionTitle: { fontSize: 18, fontWeight: '600' },
  // 7.4:1 on white, as the secondary texts of the wall detail.
  empty: { color: '#555555' },
});
