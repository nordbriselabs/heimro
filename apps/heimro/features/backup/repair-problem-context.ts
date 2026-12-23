/**
 * Hands every screen what the app has to say about the repair of an interrupted restore (#305). The
 * root layout provides it above the data access: a renewal builds all screens anew, so none of this
 * may live in a screen. Without a provider there is nothing to say.
 */
import { createContext, useContext } from 'react';

import type { RepairProblem } from '../../services/app-start/app-start';
import type { SupportDiagnosis } from '../../services/support/contact-support';

/** A repair problem and what the buttons of its message do. */
export interface RepairProblemState {
  readonly problem: RepairProblem;
  /** Runs the repair again behind its notice; a second tap starts nothing. */
  readonly retry: () => void;
  /** Opens the email draft. */
  readonly contactSupport: (diagnosis: SupportDiagnosis) => void;
}

const RepairProblemContext = createContext<RepairProblemState | null>(null);

export const RepairProblemProvider = RepairProblemContext.Provider;

/** The problem a screen shows instead of its data (`RepairFailedNotice`), or null. */
export function useRepairProblem(): RepairProblemState | null {
  return useContext(RepairProblemContext);
}
