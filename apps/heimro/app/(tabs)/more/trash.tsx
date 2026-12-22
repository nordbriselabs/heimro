import { TrashScreen } from '../../../features/trash/trash-screen';
import { sessionKeptPurgedFiles } from '../../../services/housekeeping/kept-purged-files';
import { emptyTrashLive, purgeTrashGroupLive } from '../../../services/trash/live-manual-purge';

/** Takes the pending note (#167); stable, as the screen's focus effect needs. */
const takePendingKeptFiles = () => sessionKeptPurgedFiles.takePending();

/** Keeps the note of "Papierkorb leeren" for the next visit if the user left meanwhile (#285). */
const deferKeptFilesNote = (count: number) => sessionKeptPurgedFiles.deferNote(count);

/**
 * The trash (`/more/trash`), reached from the More tab: every trash group (#189), each with
 * "Wiederherstellen" (#191) and "Endgültig löschen" on the device (#178), "Papierkorb leeren" for
 * all of them (#166), and the calm note on files that stay for now (#167).
 */
export default function TrashRoute() {
  return (
    <TrashScreen
      purge={purgeTrashGroupLive}
      empty={emptyTrashLive}
      takePendingKeptFiles={takePendingKeptFiles}
      deferKeptFilesNote={deferKeptFilesNote}
    />
  );
}
