/**
 * Opens a contact's phone number, e-mail address or website in the app the device has for it
 * (#473): the phone app with the number filled in, a new e-mail, the browser. Only a tap calls it,
 * and only with an address built from checked parts (`contact-address.ts`). Heimro itself loads
 * nothing.
 */
import { Linking } from 'react-native';

import { i18n } from '../../i18n';
import { askWithAlert, type AskDialog, type Dialog } from '../../services/dialog';
import type { ContactUrl } from './contact-address';

/** What a contact can be reached by; also the names of its fields. */
export type ContactChannel = 'phone' | 'email' | 'website';

/** What to open and how to name it. */
export interface ContactAddress {
  readonly channel: ContactChannel;
  readonly url: ContactUrl;
  /** The number or address as stored, for the notice; never opened. */
  readonly shown: string;
}

/** The platform parts, injected so the tests need no device. */
export interface OpenContactAddressDeps {
  /** Opens `url` in the app that handles it; rejects when no app can (`Linking.openURL`). */
  readonly openUrl: (url: ContactUrl) => Promise<unknown>;
  readonly ask: AskDialog;
}

const LIVE_DEPS: OpenContactAddressDeps = {
  openUrl: (url) => Linking.openURL(url),
  ask: askWithAlert,
};

/**
 * Opens the address. `canOpenURL` is not asked first, for the reason in `contactSupport`. When no
 * app opened, a notice says so with the number or address, and "Erneut versuchen" tries again. The
 * platform's error is dropped, not logged: its text holds the address. Never rejects.
 */
export async function openContactAddress(
  { channel, url, shown }: ContactAddress,
  deps: OpenContactAddressDeps = LIVE_DEPS,
): Promise<void> {
  for (;;) {
    const opened = await deps.openUrl(url).then(
      () => true,
      () => false,
    );
    if (opened || (await deps.ask(notOpenedDialog(channel, shown))) === 'close') return;
  }
}

function notOpenedDialog(channel: ContactChannel, shown: string): Dialog<'retry' | 'close'> {
  return {
    title: i18n.t(`contactDetail.notOpened.${channel}Title`),
    message: i18n.t(`contactDetail.notOpened.${channel}`, { value: shown }),
    buttons: [
      { choice: 'close', label: i18n.t('contactDetail.notOpened.close'), style: 'cancel' },
      { choice: 'retry', label: i18n.t('contactDetail.notOpened.retry'), style: 'default' },
    ],
    dismissChoice: 'close',
  };
}
