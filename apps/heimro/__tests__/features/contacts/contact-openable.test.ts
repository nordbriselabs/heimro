import { describe, expect, it } from '@jest/globals';

import {
  looksLikeEmailAddress,
  looksLikePhoneNumber,
  looksLikeWebAddress,
} from '../../../features/contacts/contact-openable';

describe('looksLikePhoneNumber', () => {
  it.each([
    '112',
    '030 23125000',
    ' 030/23125-000 ',
    '+49 30 23125000',
    '(030) 23125.000',
    '(+49) 30\u00A023125\u2013000',
    '0049 30 23125000',
  ])('takes %s', (text) => expect(looksLikePhoneNumber(text)).toBe(true));

  it.each([
    '12',
    '030 23125000 (ab 8 Uhr)',
    '030 23125000 / 0171 39200000',
    '*21*030#',
    '49+30',
    '++49 30 231',
    'tel:03023125000',
  ])('refuses %s', (text) => expect(looksLikePhoneNumber(text)).toBe(false));
});

describe('looksLikeEmailAddress', () => {
  it.each(['name@example.org', ' Vor.Name+haus@mail.example.org ', 'post@m\u00FCller.example'])(
    'takes %s',
    (text) => expect(looksLikeEmailAddress(text)).toBe(true),
  );

  it.each([
    'name',
    'name@example',
    '@example.org',
    'Erika <name@example.org>',
    'name@example.org, zwei@example.org',
    'a@example.org,b@example.org',
    'a@b@example.org',
    'name@example.org?bcc=b@example.org',
    'na me@example.org',
    'mailto:name@example.org',
  ])('refuses %s', (text) => expect(looksLikeEmailAddress(text)).toBe(false));
});

describe('looksLikeWebAddress', () => {
  it.each([
    'example.org',
    ' www.example.org ',
    'HTTPS://www.example.org/kontakt?seite=1#oben',
    'http://m\u00FCller.example:8080/',
    'example.org?x',
  ])('takes %s', (text) => expect(looksLikeWebAddress(text)).toBe(true));

  it.each([
    'example',
    'www. example.org',
    'javascript:alert(1)',
    'javascript:alert.example.org',
    'file:///etc/hosts',
    'ftp://example.org',
    'https://name:wort@example.org',
    'example.org@evil.example',
    'https:/example.org',
    'example..org',
    'example.org:80a',
  ])('refuses %s', (text) => expect(looksLikeWebAddress(text)).toBe(false));

  it('answers fast for a long text that never fits', () => {
    expect(looksLikeWebAddress(`${'a.'.repeat(100_000)}!`)).toBe(false);
    expect(looksLikeEmailAddress(`a@${'a.'.repeat(100_000)}!`)).toBe(false);
  });
});
