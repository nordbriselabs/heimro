import { afterEach, describe, expect, it, jest } from '@jest/globals';
import { Alert, Linking } from 'react-native';

import { de } from '../../../i18n/de';
import type { AskDialog, Dialog } from '../../../services/dialog';
import {
  contactSupport,
  SUPPORT_EMAIL_ADDRESS,
  supportMailUrl,
  type ContactSupportDeps,
  type SupportCountName,
  type SupportDiagnosis,
} from '../../../services/support/contact-support';

/** Splits a `mailto:` URL into its address and decoded header fields (RFC 6068). */
function parseMailto(url: string) {
  const match = /^mailto:([^?]*)\?(.*)$/.exec(url);
  if (match === null) throw new Error(`test: not a mailto URL with headers: ${url}`);
  const [, address, query] = match;
  const fields = new Map<string, string>();
  for (const pair of (query ?? '').split('&')) {
    const [key = '', value = ''] = pair.split('=');
    fields.set(key, decodeURIComponent(value));
  }
  return { address, fields };
}

/** An `AskDialog` that answers with `choices` in turn and records every dialog it was shown. */
function scriptedAsk(choices: readonly string[]) {
  const shown: Dialog<string>[] = [];
  const answers = [...choices];
  const ask = ((dialog: Dialog<string>) => {
    shown.push(dialog);
    const answer = answers.shift();
    if (answer === undefined) throw new Error('test: dialog shown more often than scripted');
    return Promise.resolve(answer);
  }) as AskDialog;
  return { ask, shown };
}

/** An `openUrl` that fails `failures` times, then opens; records every URL it got. */
function openUrlFailing(failures: number) {
  const urls: string[] = [];
  let left = failures;
  const openUrl: ContactSupportDeps['openUrl'] = (url) => {
    urls.push(url);
    if (left > 0) {
      left -= 1;
      return Promise.reject(new Error('Unable to open URL'));
    }
    return Promise.resolve(true);
  };
  return { openUrl, urls };
}

describe('SUPPORT_EMAIL_ADDRESS', () => {
  it('is the address the founder decided on #351', () => {
    expect(SUPPORT_EMAIL_ADDRESS).toBe('support@nordbriselabs.de');
  });
});

describe('supportMailUrl', () => {
  it('addresses the draft to the support address', () => {
    const { address } = parseMailto(supportMailUrl());

    expect(address).toBe(SUPPORT_EMAIL_ADDRESS);
  });

  it('carries only the fixed German subject and body, with CRLF line breaks', () => {
    const { fields } = parseMailto(supportMailUrl());

    expect([...fields.keys()]).toEqual(['subject', 'body']);
    expect(fields.get('subject')).toBe('Heimro: Bitte um Hilfe');
    expect(fields.get('body')).toBe(de.supportContact.mailBody.replace(/\n/g, '\r\n'));
    expect(fields.get('body')).toContain('was passiert ist');
  });

  it('percent-encodes spaces, umlauts and line breaks, so no mail app splits the fields', () => {
    const url = supportMailUrl();
    const query = url.slice(url.indexOf('?') + 1);

    expect(query).not.toMatch(/[ \r\n]/);
    expect(query).toContain('%0D%0A');
    expect(query.split('&')).toHaveLength(2);
  });

  it('adds no diagnosis block without a diagnosis', () => {
    const { fields } = parseMailto(supportMailUrl());

    expect(fields.get('body')).not.toContain(de.supportContact.diagnosisHeading);
  });
});

/** `true` only when `T` is a closed set of literals, so `pnpm typecheck` fails if it widens. */
type IsClosed<T> = string extends T ? false : true;

/** `true` only when `T` is empty. */
type IsNever<T> = [T] extends [never] ? true : false;

describe('SupportDiagnosis', () => {
  it('takes no free text by type: codes, details and count names are closed unions', () => {
    const closed: [
      IsClosed<SupportDiagnosis['code']>,
      IsClosed<NonNullable<SupportDiagnosis['details']>[number]>,
      IsClosed<keyof NonNullable<SupportDiagnosis['counts']>>,
    ] = [true, true, true];

    expect(closed).toEqual([true, true, true]);
  });

  it('counts no field that holds no number, such as the never-typed step of a migration copy', () => {
    const noTextFields: IsNever<Extract<SupportCountName, 'step' | 'resultCode' | 'check'>> = true;

    expect(noTextFields).toBe(true);
  });
});

describe('supportMailUrl with a diagnosis', () => {
  /** The lines of the body below the diagnosis heading. */
  function diagnosisLines(diagnosis: SupportDiagnosis): string[] {
    const body = parseMailto(supportMailUrl(diagnosis)).fields.get('body') ?? '';
    const lines = body.split('\r\n');
    const heading = lines.indexOf(de.supportContact.diagnosisHeading);
    if (heading === -1) return [];
    return lines.slice(heading + 1);
  }

  it('carries the code, the cap and the counts of backup-too-large (ADR-0019 §1)', () => {
    const lines = diagnosisLines({
      code: 'backup-too-large',
      details: ['entries'],
      counts: { actual: 10_001, limit: 10_000 },
    });

    expect(lines).toEqual([
      'code: backup-too-large',
      'details: entries',
      'actual: 10001',
      'limit: 10000',
    ]);
  });

  it('keeps the fixed request to describe what happened before the diagnosis', () => {
    const body =
      parseMailto(supportMailUrl({ code: 'restore-recovery-failed' })).fields.get('body') ?? '';

    expect(body.startsWith(de.supportContact.mailBody.replace(/\n/g, '\r\n'))).toBe(true);
    expect(body.endsWith('code: restore-recovery-failed')).toBe(true);
  });

  it('lists every failed step of a failed leftover cleanup in order', () => {
    const lines = diagnosisLines({
      code: 'leftoverCleanupFailed',
      details: ['partial', 'snapshot-partial', 'partial'],
    });

    expect(lines).toEqual([
      'code: leftoverCleanupFailed',
      'details: partial, snapshot-partial, partial',
    ]);
  });

  it('carries the code of document copies that could not be deleted (ADR-0060 §8)', () => {
    expect(diagnosisLines({ code: 'documentCopiesCleanupFailed' })).toEqual([
      'code: documentCopiesCleanupFailed',
    ]);
  });

  it('carries the step and reason of a backup snapshot that found its target taken (B2)', () => {
    const lines = diagnosisLines({
      code: 'snapshot-failed',
      details: ['B2', 'target-exists'],
    });

    expect(lines).toEqual(['code: snapshot-failed', 'details: B2, target-exists']);
  });

  it('carries the SQLite result code of a failed snapshot step as a hint for support', () => {
    const lines = diagnosisLines({
      code: 'snapshot-failed',
      details: ['B3', 'error', 'SQLITE_IOERR'],
    });

    expect(lines).toEqual(['code: snapshot-failed', 'details: B3, error, SQLITE_IOERR']);
  });

  it('carries the check and the count of damaged data found by the snapshot', () => {
    const lines = diagnosisLines({
      code: 'snapshot-damaged',
      details: ['foreign-key'],
      counts: { count: 3 },
    });

    expect(lines).toEqual(['code: snapshot-damaged', 'details: foreign-key', 'count: 3']);
  });

  it('carries the step, reason and result code of a failed restore check', () => {
    const lines = diagnosisLines({
      code: 'restore-check-failed',
      details: ['R4', 'not-closed', 'SQLITE_BUSY'],
    });

    expect(lines).toEqual(['code: restore-check-failed', 'details: R4, not-closed, SQLITE_BUSY']);
  });

  it('leaves out null, fractional and non-finite counts', () => {
    const lines = diagnosisLines({
      code: 'insufficient-storage',
      counts: {
        bytesNeeded: 2048,
        bytesAvailable: null,
        count: 1.5,
        actual: Number.NaN,
        limit: Number.POSITIVE_INFINITY,
        schemaVersion: 2 ** 60,
      },
    });

    expect(lines).toEqual(['code: insufficient-storage', 'bytesNeeded: 2048']);
  });

  it('keeps free text out even when it is forced past the types', () => {
    const userText = 'Rechnung Müller.pdf\r\nbcc: someone@example.com';
    const forced = {
      code: userText,
      details: ['entries', userText, 'someone@example.com', 'bcc:x', 'B2\nbcc'],
      counts: { [userText]: 3, count: 4 },
    } as unknown as SupportDiagnosis;

    const url = supportMailUrl(forced);

    expect(diagnosisLines(forced)).toEqual(['details: entries', 'count: 4']);
    expect(decodeURIComponent(url)).not.toContain('Müller');
    expect(decodeURIComponent(url)).not.toContain('example.com');
  });

  it('adds no heading when nothing of the diagnosis passes the checks', () => {
    const forced = { code: 'Free text' } as unknown as SupportDiagnosis;

    expect(supportMailUrl(forced)).toBe(supportMailUrl());
  });
});

describe('contactSupport', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('opens the draft and shows no notice', async () => {
    const { openUrl, urls } = openUrlFailing(0);
    const { ask, shown } = scriptedAsk([]);

    await expect(contactSupport({ deps: { openUrl, ask } })).resolves.toBe('opened');

    expect(urls).toEqual([supportMailUrl()]);
    expect(shown).toEqual([]);
  });

  it('says what happened and how to go on when no mail app opens the draft', async () => {
    const { openUrl } = openUrlFailing(1);
    const { ask, shown } = scriptedAsk(['close']);

    await expect(contactSupport({ deps: { openUrl, ask } })).resolves.toBe('closed');

    expect(shown).toHaveLength(1);
    const [notice] = shown;
    expect(notice?.title).toBe('E-Mail nicht geöffnet');
    expect(notice?.message).toContain('keine E-Mail-App');
    expect(notice?.message).toContain('E-Mail an support@nordbriselabs.de schreiben');
    expect(notice?.buttons.map(({ choice, label, style }) => [choice, label, style])).toEqual([
      ['close', 'Schließen', 'cancel'],
      ['retry', 'Erneut versuchen', 'default'],
    ]);
    expect(notice?.dismissChoice).toBe('close');
  });

  it('tries the same draft again on "Erneut versuchen" until it opens', async () => {
    const { openUrl, urls } = openUrlFailing(2);
    const { ask, shown } = scriptedAsk(['retry', 'retry']);

    await expect(contactSupport({ deps: { openUrl, ask } })).resolves.toBe('opened');

    expect(urls).toEqual([supportMailUrl(), supportMailUrl(), supportMailUrl()]);
    expect(shown).toHaveLength(2);
  });

  it('stops when the notice is closed after a retry failed again', async () => {
    const { openUrl, urls } = openUrlFailing(5);
    const { ask } = scriptedAsk(['retry', 'close']);

    await expect(contactSupport({ deps: { openUrl, ask } })).resolves.toBe('closed');

    expect(urls).toHaveLength(2);
  });

  it('opens the draft with the codes and counts of the given diagnosis', async () => {
    const { openUrl, urls } = openUrlFailing(1);
    const { ask } = scriptedAsk(['retry']);
    const diagnosis: SupportDiagnosis = {
      code: 'backup-too-large',
      details: ['missing-files'],
      counts: { actual: 5, limit: 4 },
    };

    await expect(contactSupport({ diagnosis, deps: { openUrl, ask } })).resolves.toBe('opened');

    expect(urls).toEqual([supportMailUrl(diagnosis), supportMailUrl(diagnosis)]);
    expect(urls[0]).not.toBe(supportMailUrl());
  });

  it('uses React Native Linking and Alert by default', async () => {
    const openURL = jest.spyOn(Linking, 'openURL').mockRejectedValue(new Error('no mail app'));
    const alert = jest.spyOn(Alert, 'alert').mockImplementation((_title, _message, buttons) => {
      buttons?.find((button) => button.style === 'cancel')?.onPress?.();
    });

    await expect(contactSupport()).resolves.toBe('closed');

    expect(openURL).toHaveBeenCalledWith(supportMailUrl());
    expect(alert).toHaveBeenCalledTimes(1);
    expect(alert.mock.calls[0]?.[0]).toBe('E-Mail nicht geöffnet');
  });
});
