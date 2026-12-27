/**
 * The list the three sections of the Documents tab share (#471): one row per entry with a title
 * and a few details, or a text for the empty list. The rows are no buttons: they get one with the
 * detail screens.
 */
import type { EntityId } from '@nordbrise/home-core';
import type { ReactElement } from 'react';
import { FlatList, StyleSheet, Text, View } from 'react-native';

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
}

/** The rows in the given order, or the empty text. */
export function RecordList({ rows, header, emptyTitle, empty }: RecordListProps) {
  return (
    <FlatList
      data={rows}
      keyExtractor={(row) => row.id}
      renderItem={({ item }) => <Row row={item} />}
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

/** One entry, read by a screen reader as one text. */
function Row({ row }: { readonly row: RecordRow }) {
  return (
    <View
      accessible
      accessibilityLabel={[row.title, ...row.lines.flat()].join(', ')}
      style={styles.row}
    >
      <Text style={styles.rowTitle}>{row.title}</Text>
      {row.lines.map((parts, index) => (
        // The lines of a row have no identity of their own and never change their order.
        <Text key={index} style={styles.rowDetails}>
          {parts.join(' · ')}
        </Text>
      ))}
    </View>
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
  rowTitle: { fontSize: 16, fontWeight: '500', color: '#1A1A1A' },
  // Above 6.8:1 on the row's background, as the rows of the trash.
  rowDetails: { fontSize: 14, color: '#555555' },
  empty: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 12, padding: 24 },
  emptyTitle: { fontSize: 20, fontWeight: 'bold', textAlign: 'center' },
  emptyText: { textAlign: 'center' },
});
