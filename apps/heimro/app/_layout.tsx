// Initialises i18n before any screen renders.
import '../i18n';

import { Slot } from 'expo-router';
import { useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { Alert } from 'react-native';

import {
  markFirstScreenShown,
  onInterruptedRestoreNotice,
  requestStartCleanup,
} from '../services/backup/expo-start-cleanup';
import {
  DataAccessProvider,
  useRenewableDataAccess,
} from '../services/data-access/data-access-context';
import { liveDataAccess } from '../services/data-access/live-data-access';
import { requestStartHousekeeping } from '../services/housekeeping/expo-start-housekeeping';

// Opens the database and runs pending migrations before any screen renders (ADR-0011). It never
// throws; the status stays in the `globalThis` slot, so a Fast Refresh re-run of this module does
// not open `home.db` again. The safe-mode screen that shows a failed status is a separate issue.
// The screens get the repositories through the context below, none if the start failed, and new ones
// once `renewLiveDataAccess` was called (#304).
const dataAccessAtStart = liveDataAccess();

// The start cleanup (ADR-0025): empties `<cache>/support/` on every start, so support data never
// outlives the run that wrote it (ADR-0012 §6, #250), and runs the leftover cleanup of a normal
// start (ADR-0012 §5), both without deleting through a link. Requests the data lock now, so
// every backup, restore or support data write queues behind it, but does its work only after the
// first screen (the effect below) or 5 s at the latest. Once per runtime, never throws, and
// nothing here waits for it.
void requestStartCleanup();

// The housekeeping round (#192; ADR-0026 §3–§4, ADR-0028 §2): the automatic purge after 30 days
// with its clock guard, the purged rows' files and the WAL checkpoint retry. Requested right after
// the start cleanup, so it waits behind it in the data lock's queue (without blocking writes), and
// only on a normal start: not in safe mode, not after an interrupted restore. The request reads the
// newest stored time right here, before the first screen and so before any user edit, so an edit
// while the round waits cannot lift the purge's clock guard. Once per runtime, never throws, and
// nothing here waits for it.
void requestStartHousekeeping();

// Development builds only: the dev-menu items of the `stored-file-stat` self-test (#205), its write
// self-test (ADR-0040 §5), the `backup-exclusion` check (ADR-0039 §4) and the restart latch
// (ADR-0046 §5), in one call, since each call replaces the items before. A `require` inside
// `__DEV__`, so Metro drops them all from release bundles. Registering loads no native module of our
// own; only tapping an item does.
if (__DEV__) {
  const selfTestMenu: typeof import('../modules/stored-file-stat/self-test-menu') = require('../modules/stored-file-stat/self-test-menu');
  const exclusionCheck: typeof import('../modules/backup-exclusion/check-menu') = require('../modules/backup-exclusion/check-menu');
  const writeSelfTest: typeof import('../modules/stored-file-stat/write-self-test-menu') = require('../modules/stored-file-stat/write-self-test-menu');
  const restoreLatch: typeof import('../modules/stored-file-stat/restore-latch-menu') = require('../modules/stored-file-stat/restore-latch-menu');
  selfTestMenu.registerStoredFileStatSelfTest([
    writeSelfTest.storedFileWriteSelfTestItem,
    exclusionCheck.backupExclusionCheckItem,
    ...restoreLatch.restoreLatchItems,
  ]);
}

/**
 * Root layout. A plain slot: no navigator, so no header with untranslated text. Every screen gets
 * the data access through `useDataAccess()`; after a renewal every screen is mounted anew.
 * Its mount effect gives the start cleanup the signal "first screen shown". It is the only place
 * that shows the notice about an interrupted restore (ADR-0025 §4), once the start cleanup raised
 * it.
 */
export default function RootLayout() {
  const { t } = useTranslation();
  const dataAccess = useRenewableDataAccess(dataAccessAtStart);
  useEffect(() => {
    markFirstScreenShown();
  }, []);
  useEffect(
    () =>
      onInterruptedRestoreNotice(() => {
        Alert.alert(t('restoreInterrupted.title'), t('restoreInterrupted.message'), [
          { text: t('restoreInterrupted.ok') },
        ]);
      }),
    [t],
  );
  return (
    <DataAccessProvider value={dataAccess}>
      <Slot />
    </DataAccessProvider>
  );
}
