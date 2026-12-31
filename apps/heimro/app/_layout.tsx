// Initialises i18n before any screen renders.
import '../i18n';

import { Slot } from 'expo-router';
import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { useTranslation } from 'react-i18next';
import { Alert } from 'react-native';

import {
  RepairProblemProvider,
  type RepairProblemState,
} from '../features/backup/repair-problem-context';
import { RestoreCovered, type RestoreCoverService } from '../features/backup/restore-cover';
import { RestoreRepairNotice } from '../features/backup/restore-repair-notice';
import { usePendingPhoto } from '../features/photos/use-pending-photo';
import { useAppIsActive } from '../features/ui/use-app-is-active';
import { appStartPhase, onAppStartPhaseChanged } from '../services/app-start/app-start';
import {
  liveRepairProblem,
  retryLiveRepair,
  showLiveRepairResult,
  startLiveApp,
} from '../services/app-start/live-app-start';
import {
  markFirstScreenShown,
  onInterruptedRestoreNotice,
} from '../services/backup/expo-start-cleanup';
import {
  endInterruptedRestoreNoticeHold,
  holdInterruptedRestoreNotice,
} from '../services/backup/restore-notice';
import { onShownRestoreChanged, shownRestore } from '../services/backup/shown-restore';
import {
  DataAccessProvider,
  useRenewableDataAccess,
} from '../services/data-access/data-access-context';
import { liveDataAccess } from '../services/data-access/live-data-access';
import { storageSettingsOpener } from '../services/storage-settings';
import { contactSupport } from '../services/support/contact-support';

// Starts the app before any screen renders, once per runtime: a Fast Refresh re-run of this module
// does nothing. It never throws, and nothing here waits for it. In this order (`app-start.ts`):
//
// 0. Only if a restore was interrupted (ADR-0046 §1): its repair, which begins once the notice below
//    is drawn. The steps after it then follow when it has ended.
// 1. The database with its pending migrations (ADR-0011). The status stays in the `globalThis` slot;
//    the safe-mode screen that shows a failed one is a separate issue (#3). The screens get the
//    repositories through the context below, none if the start failed.
// 2. The start cleanup (ADR-0025): empties `<cache>/support/` on every start, so support data never
//    outlives the run that wrote it (ADR-0012 §6, #250), and runs the leftover cleanup of a normal
//    start (ADR-0012 §5), both without deleting through a link. Requests the data lock at once, so
//    every backup, restore or support data write queues behind it, but does its work only after the
//    first screen (the effect below) or 5 s at the latest. Not if the crash guard stopped the repair.
// 3. The housekeeping round (#192; ADR-0026 §3–§4, ADR-0028 §2): the automatic purge after 30 days
//    with its clock guard, the purged rows' files and the WAL checkpoint retry. It waits behind the
//    start cleanup in the data lock's queue (without blocking writes), and runs only on a normal
//    start. The request reads the newest stored time at once, before the first screen and so before
//    any user edit, so an edit while the round waits cannot lift the purge's clock guard.
startLiveApp();

// Development builds only: the dev-menu items of the `stored-file-stat` self-test (#205), its write
// self-test (ADR-0040 §5), the `backup-exclusion` check (ADR-0039 §4), the restart latch
// (ADR-0046 §5), the earlier runtime (#351), the `document-viewer` checks (ADR-0060 §10) and the
// `document-picker` check (ADR-0044), in one call, since each call replaces the items before. A
// `require` inside `__DEV__`, so Metro drops them all from release bundles. Registering loads no
// native module of our own; only tapping an item does.
if (__DEV__) {
  const selfTestMenu: typeof import('../modules/stored-file-stat/self-test-menu') = require('../modules/stored-file-stat/self-test-menu');
  const exclusionCheck: typeof import('../modules/backup-exclusion/check-menu') = require('../modules/backup-exclusion/check-menu');
  const writeSelfTest: typeof import('../modules/stored-file-stat/write-self-test-menu') = require('../modules/stored-file-stat/write-self-test-menu');
  const restoreLatch: typeof import('../modules/stored-file-stat/restore-latch-menu') = require('../modules/stored-file-stat/restore-latch-menu');
  const runtimeCount: typeof import('../modules/stored-file-stat/runtime-count-menu') = require('../modules/stored-file-stat/runtime-count-menu');
  const documentViewer: typeof import('../modules/document-viewer/check-menu') = require('../modules/document-viewer/check-menu');
  const documentPicker: typeof import('../modules/document-picker/check-menu') = require('../modules/document-picker/check-menu');
  selfTestMenu.registerStoredFileStatSelfTest([
    writeSelfTest.storedFileWriteSelfTestItem,
    exclusionCheck.backupExclusionCheckItem,
    ...restoreLatch.restoreLatchItems,
    runtimeCount.runtimeCountItem,
    ...documentViewer.documentViewerCheckItems,
    documentPicker.documentPickerCheckItem,
  ]);
}

/** The buttons of a restore's result that need no screen; the others come from who started it. */
const liveRestoreCoverService: RestoreCoverService = {
  contactSupport: (diagnosis) => void contactSupport({ diagnosis }),
  openStorageSettings: storageSettingsOpener(),
};

/**
 * Root layout: the screens, or only the notice while an interrupted restore is repaired (#304). No
 * screen is mounted below the notice, whatever route is open. A restore in the running app (#367) is
 * drawn only with the screens, so never together with the notice.
 */
export default function RootLayout() {
  // Once per mount, before the screens show any dialog. Android mounts all this again with a new
  // activity: the dialog of the one before is gone then, maybe without calling back.
  useState(() => endInterruptedRestoreNoticeHold());
  const phase = useSyncExternalStore(onAppStartPhaseChanged, appStartPhase);
  if (phase.kind === 'repairing') return <RestoreRepairNotice onDrawn={phase.noticeDrawn} />;
  return <Screens />;
}

/**
 * The screens in a plain slot: no navigator, so no header with untranslated text. Every screen gets
 * the data access through `useDataAccess()`; after a renewal every screen is mounted anew.
 * The mount effect gives the start cleanup the signal "first screen shown". This is the only place
 * that shows the notice about an interrupted restore (ADR-0025 §4), once the start cleanup raised
 * it, and the result of the repair, which takes its place (ADR-0046 §6).
 *
 * A restore in the running app lies over them until its result was confirmed (#367). Its slot is above
 * the data access, so it survives that the screens are built anew.
 */
function Screens() {
  const { t } = useTranslation();
  // The held one: the app start built it before this is drawn.
  const [atStart] = useState(liveDataAccess);
  const dataAccess = useRenewableDataAccess(atStart);
  const repairProblem = useLiveRepairProblem();
  // Only whether there is one: its progress must not draw the screens again and again.
  const isCovered = useSyncExternalStore(onShownRestoreChanged, () => shownRestore() !== null);
  // In the background Android would lose the dialog of either message below, which would then count as
  // shown (#488).
  const isActive = useAppIsActive();
  // Once per renewed data access: a result waits until the database is open, until no restore lies
  // over the screens, and until the app is in the foreground.
  useEffect(() => {
    if (isCovered || !isActive) return;
    showLiveRepairResult((result) => {
      // The notice below waits until this one is closed: on Android it would replace it unread.
      const closed = holdInterruptedRestoreNotice();
      Alert.alert(
        t(`repairResult.${result}.title`),
        t(`repairResult.${result}.message`),
        [{ text: t('repairResult.ok'), onPress: closed }],
        { onDismiss: closed },
      );
    });
  }, [dataAccess, isActive, isCovered, t]);
  useEffect(() => {
    markFirstScreenShown();
  }, []);
  // Its slot keeps the notice as well, until all that holds and the result above is closed.
  useEffect(() => {
    if (isCovered || !isActive) return undefined;
    return onInterruptedRestoreNotice((notice) => {
      Alert.alert(
        t(`restoreInterrupted.${notice}.title`),
        t(`restoreInterrupted.${notice}.message`),
        [{ text: t('restoreInterrupted.ok') }],
      );
    });
  }, [isActive, isCovered, t]);
  // A photo picked before Android ended the app (#537).
  usePendingPhoto(dataAccess.kind === 'ready' && !isCovered);
  return (
    <RestoreCovered service={liveRestoreCoverService}>
      <RepairProblemProvider value={repairProblem}>
        <DataAccessProvider value={dataAccess}>
          <Slot />
        </DataAccessProvider>
      </RepairProblemProvider>
    </RestoreCovered>
  );
}

/**
 * What the screens show about the repair (#305). Read anew on every render, which is enough: after a
 * repair the screens are mounted anew, and any other new start renders them with its data access.
 */
function useLiveRepairProblem(): RepairProblemState | null {
  const problem = liveRepairProblem();
  const kind = problem?.kind ?? null;
  const failure = problem?.failure ?? null;
  return useMemo(() => {
    if (kind === null) return null;
    return {
      problem: { kind, failure },
      retry: () => void retryLiveRepair(),
      contactSupport: (diagnosis) => void contactSupport({ diagnosis }),
    };
  }, [kind, failure]);
}
