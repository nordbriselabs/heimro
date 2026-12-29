/** Today for a screen that stays open over midnight (#480). */
import { useCallback, useState } from 'react';

import { useReloadOnReturn } from '../navigation/use-reload-on-return';
import { useOnAppReturn } from '../ui/use-app-is-active';
import { localDay } from './warranty-groups';

const readToday = (): string => localDay(new Date());

/**
 * The calendar day on the device (`YYYY-MM-DD`), read again each time the user comes back to the
 * screen or to the app.
 */
export function useToday(): string {
  const [today, setToday] = useState(readToday);
  const update = useCallback(() => setToday(readToday()), []);
  useReloadOnReturn(update);
  useOnAppReturn(update);
  return today;
}
