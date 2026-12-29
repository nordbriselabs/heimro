/**
 * Why a list of the home cannot show, each with a next step (`apps/heimro/CLAUDE.md` → "Error
 * messages"): the same in the sections of the Documents tab (#471) and the warranties (#480).
 */
import type { ParseKeys } from 'i18next';
import { router } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { StyleSheet, Text, View } from 'react-native';

import { useDataAccess } from '../../services/data-access/data-access-context';
import { repositoryErrorKeys } from '../../services/data-access/repository-error-message';
import { StartFailedNotice } from '../backup/start-failed-notice';
import { ActionButton } from '../ui/action-button';
import type { HomeProblem } from './documents-tab';

/** The route of Home, whose form creates the first home. */
const HOME_ROUTE = '/';

/** A key the message view shows; none of them takes a value. */
type MessageKey = Extract<
  ParseKeys,
  | 'documentsTab.noPropertyTitle'
  | 'documentsTab.noProperty'
  | 'documentsTab.createProperty'
  | `dataAccess.error.${string}`
  | 'routeEntity.dataUnavailableTitle'
  | 'routeEntity.dataUnavailable'
>;

/** Explains `problem`; `onRetry` reads again, offered where that can help. */
export function HomeProblemView({
  problem,
  onRetry,
}: {
  readonly problem: HomeProblem;
  readonly onRetry: () => void;
}) {
  const access = useDataAccess();
  switch (problem.kind) {
    case 'data-unavailable':
      if (access.kind === 'unavailable' && access.reason === 'data-folder-unexpected') {
        return <StartFailedNotice />;
      }
      return (
        <MessageView
          title="routeEntity.dataUnavailableTitle"
          message="routeEntity.dataUnavailable"
        />
      );
    case 'no-property':
      return (
        <MessageView
          title="documentsTab.noPropertyTitle"
          message="documentsTab.noProperty"
          action={{
            label: 'documentsTab.createProperty',
            onPress: () => router.dismissTo(HOME_ROUTE),
          }}
        />
      );
    case 'failed':
      return <ReadFailure error={problem.error} onRetry={onRetry} />;
  }
}

/** The message for an error the repository threw, with a retry where reading again can help. */
function ReadFailure({
  error,
  onRetry,
}: {
  readonly error: unknown;
  readonly onRetry: () => void;
}) {
  const { title, message, action } = repositoryErrorKeys(error);
  // A read never fails for lack of storage (only a write maps to `manage-storage`); should it
  // anyhow, reading again is no fix, so the screen offers no button.
  const retry =
    action !== null && action.kind !== 'manage-storage'
      ? { label: action.label, onPress: onRetry }
      : null;
  return <MessageView title={title} message={message} action={retry} />;
}

interface MessageViewProps {
  readonly title: MessageKey;
  readonly message: MessageKey;
  readonly action?: { readonly label: MessageKey; readonly onPress: () => void } | null;
}

/** A state without a list: title, message and an optional button with the next step. */
function MessageView({ title, message, action = null }: MessageViewProps) {
  const { t } = useTranslation();
  return (
    <View style={styles.message}>
      <Text accessibilityRole="header" style={styles.messageTitle}>
        {t(title)}
      </Text>
      <Text style={styles.messageText}>{t(message)}</Text>
      {action === null ? null : <ActionButton label={t(action.label)} onPress={action.onPress} />}
    </View>
  );
}

const styles = StyleSheet.create({
  message: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 12, padding: 24 },
  messageTitle: { fontSize: 20, fontWeight: 'bold', textAlign: 'center' },
  messageText: { textAlign: 'center' },
});
