import { MoreScreen } from '../../../features/more/more-screen';
import { sessionKeptPurgedFiles } from '../../../services/housekeeping/kept-purged-files';

/** Takes the automatic purge's pending note (#167); stable, as the screen's focus effect needs. */
const takePendingKeptFiles = () => sessionKeptPurgedFiles.takePending();

/** The More tab: its entries (backup and trash) and the note on the areas still to come. */
export default function MoreTab() {
  return <MoreScreen takePendingKeptFiles={takePendingKeptFiles} />;
}
