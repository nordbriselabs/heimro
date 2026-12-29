/**
 * The frame of a screen that a route opens with an entity ID (room detail, wall detail, creating a
 * room on a floor, renaming a room): it looks the entity up (`route-entity.ts`) and renders it, or
 * explains why it cannot – what happened, what was wrong, what now – with a way back to Home and,
 * where it can help, a retry (`apps/heimro/CLAUDE.md` → "Error messages"). Unless switched off, it
 * looks the entity up again when the user comes back to the screen, so a change saved on a screen
 * above shows.
 */
import type { ParseKeys } from 'i18next';
import { router } from 'expo-router';
import { useCallback, useMemo, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { StyleSheet, Text, View } from 'react-native';

import type { ReadyDataAccess } from '../../services/data-access/data-access';
import { useDataAccess } from '../../services/data-access/data-access-context';
import { repositoryErrorKeys } from '../../services/data-access/repository-error-message';
import { RepairFailedNotice } from '../backup/repair-failed-notice';
import { useRepairProblem } from '../backup/repair-problem-context';
import { leaveToDocuments } from '../navigation/leave-to-documents';
import { useReloadOnReturn } from '../navigation/use-reload-on-return';
import { ActionButton } from '../ui/action-button';
import { lookUpRouteEntity, type FindEntity, type RouteParam } from './route-entity';

/** The route Home sits on; an error offers the way back to it unless the screen names another. */
const HOME_ROUTE = '/';

/** Stands in for the reload on return where a screen switched it off; module level, so stable. */
const NO_RELOAD = (): void => undefined;

/** A key of this screen's own texts in `de.ts`; none of them takes a value. */
type RouteEntityKey = Extract<ParseKeys, `routeEntity.${string}`>;

/** A key the error view shows: its own texts or a repository error's (`repositoryErrorKeys`). */
type ErrorTextKey = RouteEntityKey | Extract<ParseKeys, `dataAccess.error.${string}`>;

/** The texts of one entity kind for the case that the route names no active entity. */
export interface NotFoundKeys {
  readonly title: RouteEntityKey;
  readonly message: RouteEntityKey;
}

/** The button below every error: its label, and how it leaves the screen. */
export interface WayOut {
  readonly label: RouteEntityKey;
  readonly leave: () => void;
}

const TO_HOME: WayOut = {
  label: 'routeEntity.toHome',
  leave: () => router.dismissTo(HOME_ROUTE),
};

/** For a document, contact or device, whose lists are on the Documents tab. */
export const TO_DOCUMENTS: WayOut = { label: 'routeEntity.toDocuments', leave: leaveToDocuments };

/** Props of `RouteEntityScreen`. */
export interface RouteEntityScreenProps<Entity> {
  /** The ID parameter of the route, as `useLocalSearchParams` hands it over. */
  readonly param: RouteParam;
  /** Reads the entity; a stable function (module level), so the lookup runs once per ID. */
  readonly find: FindEntity<Entity>;
  readonly notFound: NotFoundKeys;
  /** The way out of an error (default: Home), for an entity whose list is on another tab. */
  readonly wayOut?: WayOut;
  /**
   * Whether to look the entity up again when the user comes back to the screen (default: yes).
   * A form switches it off: a failed read on return would replace the form with the error view,
   * and its retry would mount a new form – typed input, the ID of a new entity and the lock after
   * an uncertain save would be lost. A form whose lists can change on another screen reads them
   * again itself (`features/documents/link-choices.ts`).
   */
  readonly reloadOnReturn?: boolean;
  /**
   * Whether the found entity fills the whole screen (default: no). A full view (the photo viewer)
   * draws its own edges; every other screen gets the centred, padded frame.
   */
  readonly fill?: boolean;
  /**
   * Renders the found entity; `access` is the one it was read from, for writes below it, and
   * `reload` looks the entity up again (after a failed delete whose outcome is open).
   */
  readonly children: (entity: Entity, access: ReadyDataAccess, reload: () => void) => ReactNode;
}

/** Shows the entity that the route's ID names, or an error with a next step. */
export function RouteEntityScreen<Entity>({
  param,
  find,
  notFound,
  wayOut = TO_HOME,
  reloadOnReturn = true,
  fill = false,
  children,
}: RouteEntityScreenProps<Entity>) {
  const access = useDataAccess();
  const repairProblem = useRepairProblem();
  // A retry or a return to the screen bumps `attempt`; being a dependency, it makes the memo run
  // the lookup again.
  const [attempt, setAttempt] = useState(0);
  const lookup = useMemo(
    () => lookUpRouteEntity(access, param, find),
    // `attempt` is not read inside on purpose: it is only the retry trigger.
    [access, param, find, attempt],
  );
  const retry = useCallback(() => setAttempt((previous) => previous + 1), []);
  useReloadOnReturn(reloadOnReturn ? retry : NO_RELOAD);

  switch (lookup.kind) {
    case 'found':
      return (
        <View style={fill ? styles.fill : styles.container}>
          {children(lookup.entity, lookup.access, retry)}
        </View>
      );
    case 'not-found':
      return <RouteEntityError title={notFound.title} message={notFound.message} wayOut={wayOut} />;
    case 'data-unavailable':
      if (repairProblem !== null) return <RepairFailedNotice state={repairProblem} />;
      return (
        <RouteEntityError
          title="routeEntity.dataUnavailableTitle"
          message="routeEntity.dataUnavailable"
          wayOut={wayOut}
        />
      );
    case 'failed':
      return <ReadFailure error={lookup.error} onRetry={retry} wayOut={wayOut} />;
  }
}

/** The message for an error the repository threw, with a retry where reading again can help. */
function ReadFailure({
  error,
  onRetry,
  wayOut,
}: {
  readonly error: unknown;
  readonly onRetry: () => void;
  readonly wayOut: WayOut;
}) {
  const { title, message, action } = repositoryErrorKeys(error);
  // A read never fails for lack of storage (only a write maps to `manage-storage`); should it
  // anyhow, reading again is no fix, so the screen offers only the way out.
  const retry =
    action !== null && action.kind !== 'manage-storage'
      ? { label: action.label, onPress: onRetry }
      : null;
  return <RouteEntityError title={title} message={message} retry={retry} wayOut={wayOut} />;
}

interface RouteEntityErrorProps {
  readonly title: ErrorTextKey;
  readonly message: ErrorTextKey;
  readonly retry?: { readonly label: ErrorTextKey; readonly onPress: () => void } | null;
  readonly wayOut: WayOut;
}

/** An error in the screen's body: title, message, an optional retry and the way out. */
function RouteEntityError({ title, message, retry = null, wayOut }: RouteEntityErrorProps) {
  const { t } = useTranslation();
  return (
    <View style={styles.container}>
      <Text accessibilityRole="header" style={styles.title}>
        {t(title)}
      </Text>
      <Text style={styles.message}>{t(message)}</Text>
      {retry === null ? null : <ActionButton label={t(retry.label)} onPress={retry.onPress} />}
      <ActionButton label={t(wayOut.label)} onPress={wayOut.leave} />
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  container: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 12, padding: 24 },
  title: { fontSize: 20, fontWeight: 'bold', textAlign: 'center' },
  message: { textAlign: 'center' },
});
