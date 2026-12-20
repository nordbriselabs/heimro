import { TrashScreen } from '../../../features/trash/trash-screen';
import { emptyTrashLive, purgeTrashGroupLive } from '../../../services/trash/live-manual-purge';

/**
 * The trash (`/more/trash`), reached from the More tab: every trash group (#189), each with
 * "Endgültig löschen" on the device (#178), and "Papierkorb leeren" for all of them (#166).
 */
export default function TrashRoute() {
  return <TrashScreen purge={purgeTrashGroupLive} empty={emptyTrashLive} />;
}
