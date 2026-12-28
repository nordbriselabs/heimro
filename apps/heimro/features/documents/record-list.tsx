/**
 * The list the three sections of the Documents tab share (#471): one row per entry with a title
 * and a few details, or a text for the empty list. The rows are buttons only where the section has
 * a screen to open (`open`).
 */
import type { EntityId } from '@nordbrise/home-core';
import type { ReactElement } from 'react';
import { FlatList, Pressable, StyleSheet, Text, View } from 'react-native';

/** One row; every text is ready to show. */
export interface RecordRow {
  readonly id: EntityId;
  readonly title: string;
  /** The lines below the title, each of one or more parts. */
  readonly lines: readonly (readonly string[])[];
}

/** Props of `RecordList`. */
export interface RecordListProps {
  readonly rows: readonly RecordRow[];
  /** Stays above the rows and scrolls with them, also while there are none. */
  readonly header?: ReactElement;
  /** The translated title and text while there are no rows. */
  readonly emptyTitle: string;
  readonly empty: string;
  /** What a tap on a row does; left out, the rows only show. */
  readonly open?: OpenRow;
}

/** Makes the rows buttons. */
export interface OpenRow {
  /** What a tap does, translated, for a screen reader. */
  readonly hint: string;
  readonly onOpen: (id: EntityId) => void;
}

/** The rows in the given order, or the empty text. */
export function RecordList({ rows, header, emptyTitle, empty, open }: RecordListProps) {
  return (
    <FlatList
      data={rows}
      keyExtractor={(row) => row.id}
      renderItem={({ item }) => <RecordRowView row={item} open={open} />}
      ListHeaderComponent={header}
      ListEmptyComponent={
        <View style={styles.empty}>
          <Text accessibilityRole="header" style={styles.emptyTitle}>
            {emptyTitle}
          </Text>
          <Text style={styles.emptyText}>{empty}</Text>
        </View>
      }
      contentContainerStyle={styles.list}
    />
  );
}

/** One entry, read by a screen reader as one text; also used by `detail-page.tsx`. */
export function RecordRowView({
  row,
  open,
}: {
  readonly row: RecordRow;
  readonly open?: OpenRow | undefined;
}) {
  const label = [row.title, ...row.lines.flat()].join(', ');
  const content = (
    <>
      <Text style={styles.rowTitle}>{row.title}</Text>
      {row.lines.map((parts, index) => (
        // The lines of a row have no identity of their own and never change their order.
        <Text key={index} style={styles.rowDetails}>
          {parts.join(' · ')}
        </Text>
      ))}
    </>
  );
  if (open === undefined) {
    return (
      <View accessible accessibilityLabel={label} style={styles.row}>
        {content}
      </View>
    );
  }
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityHint={open.hint}
      onPress={() => open.onOpen(row.id)}
      style={({ pressed }) => [styles.row, pressed ? styles.rowPressed : null]}
    >
      {content}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  list: { flexGrow: 1, padding: 16, gap: 12 },
  row: {
    gap: 2,
    padding: 12,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: '#B0B7C3',
    backgroundColor: '#F4F6FA',
  },
  rowPressed: { backgroundColor: '#EAF1FA' },
  rowTitle: { fontSize: 16, fontWeight: '500', color: '#1A1A1A' },
  // Above 6.8:1 on the row's background, as the rows of the trash.
  rowDetails: { fontSize: 14, color: '#555555' },
  empty: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 12, padding: 24 },
  emptyTitle: { fontSize: 20, fontWeight: 'bold', textAlign: 'center' },
  emptyText: { textAlign: 'center' },
});
