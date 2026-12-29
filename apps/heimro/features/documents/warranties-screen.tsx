/**
 * The warranties of the home (#480), reached from the documents: those that end soon, those that
 * still run and those that have expired, each group under a heading. A group without entries does
 * not show; without any entry a text says how one gets in. A tap opens the document's page. Coming
 * back to the screen reads again, coming back to the app only looks at the day.
 */
import { useCallback, useMemo, useState } from 'react';
import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';
import { SectionList, StyleSheet, Text } from 'react-native';

import { format } from '../../i18n/format';
import { useDataAccess } from '../../services/data-access/data-access-context';
import { RepairFailedNotice } from '../backup/repair-failed-notice';
import { useRepairProblem } from '../backup/repair-problem-context';
import { useReloadOnReturn } from '../navigation/use-reload-on-return';
import { colors, fontSize } from '../ui/theme';
import { HomeProblemView } from './home-problem';
import { useOpenDocument } from './open-document';
import { RecordList, RecordRowView, type RecordRow } from './record-list';
import { roomLabel } from './room-label';
import { useToday } from './use-today';
import { loadWarranties, type Warranty } from './warranties';
import { groupWarranties, SOON_DAYS } from './warranty-groups';

/** The groups in their order on the screen. */
const GROUPS = ['soon', 'running', 'expired'] as const;

/** Shows the groups, or why it cannot, with a next step. */
export function WarrantiesScreen() {
  const access = useDataAccess();
  const repairProblem = useRepairProblem();
  // Bumped by a retry or a return to the screen, which makes the memo read again.
  const [attempt, setAttempt] = useState(0);
  const load = useMemo(
    () => loadWarranties(access),
    // `attempt` is not read inside on purpose: it is only the retry trigger.
    [access, attempt],
  );
  const reload = useCallback(() => setAttempt((previous) => previous + 1), []);
  useReloadOnReturn(reload);

  // Also over data that did load, as in the Documents tab: a required restart comes first.
  if (repairProblem !== null) return <RepairFailedNotice state={repairProblem} />;
  if (load.kind !== 'warranties') return <HomeProblemView problem={load} onRetry={reload} />;
  return <WarrantyList warranties={load.warranties} />;
}

function WarrantyList({ warranties }: { readonly warranties: readonly Warranty[] }) {
  const { t } = useTranslation();
  const openDocument = useOpenDocument();
  const today = useToday();
  if (warranties.length === 0) {
    return (
      <RecordList rows={[]} emptyTitle={t('warranties.emptyTitle')} empty={t('warranties.empty')} />
    );
  }
  const groups = groupWarranties(warranties, today);
  return (
    <SectionList
      sections={GROUPS.filter((group) => groups[group].length > 0).map((group) => ({
        key: group,
        title: t(`warranties.group.${group}`, { days: format.number(SOON_DAYS) }),
        data: groups[group].map((warranty) => warrantyRow(warranty, group === 'expired', t)),
      }))}
      keyExtractor={(row) => row.id}
      renderSectionHeader={({ section }) => (
        <Text accessibilityRole="header" style={styles.group}>
          {section.title}
        </Text>
      )}
      renderItem={({ item }) => <RecordRowView row={item} open={openDocument} />}
      stickySectionHeadersEnabled={false}
      contentContainerStyle={styles.list}
    />
  );
}

/** The last day, worded by whether it is over, and below it the device and the room if known. */
function warrantyRow(
  { id, title, until, device, room }: Warranty,
  expired: boolean,
  t: TFunction,
): RecordRow {
  const day = format.calendarDay(until);
  const place = [device, room === null ? null : roomLabel(room, t)].filter((part) => part !== null);
  return {
    id,
    title,
    lines: [
      [expired ? t('warranties.ended', { day }) : t('warranties.ends', { day })],
      ...(place.length === 0 ? [] : [place]),
    ],
  };
}

const styles = StyleSheet.create({
  list: { padding: 16, gap: 12 },
  group: { fontSize: fontSize.section, fontWeight: '600', color: colors.text },
});
