import { describe, expect, it, jest } from '@jest/globals';

import { mailUrl, phoneUrl, websiteUrl } from '../../../features/contacts/contact-address';

// Node's own conversion, to check ours against.
const { domainToASCII } = jest.requireActual<{ domainToASCII: (domain: string) => string }>(
  'node:url',
);

describe('phoneUrl', () => {
  it.each([
    ['112', 'tel:112'],
    [' 030/23125-000 ', 'tel:03023125000'],
    ['030 / 23125000', 'tel:03023125000'],
    ['(030) 23125.000', 'tel:03023125000'],
    ['030\u00A023125\u2013000', 'tel:03023125000'],
    ['+49 30 23125000', 'tel:+493023125000'],
    ['0049 30 23125000', 'tel:00493023125000'],
  ])('dials %s as %s', (text, url) => expect(phoneUrl(text)).toBe(url));

  // The zero of the area code is only dialled without the country code.
  it.each([
    ['+49 (0)30 23125000', 'tel:+493023125000'],
    ['+49(0)30 23125000', 'tel:+493023125000'],
    ['+49 ( 0 ) 30 23125000', 'tel:+493023125000'],
    ['(+49) (0) 30 23125000', 'tel:+493023125000'],
    ['0049 (0)30 23125000', 'tel:00493023125000'],
    ['+49 (030) 23125000', 'tel:+493023125000'],
    ['+49 030 23125000', 'tel:+493023125000'],
    ['+43 (0)1 23125000', 'tel:+43123125000'],
    ['+41 (0)44 2312500', 'tel:+41442312500'],
    ['+31 (0)20 2312500', 'tel:+31202312500'],
    ['+31-(0)20-2312500', 'tel:+31202312500'],
    ['+31 - (0)20 2312500', 'tel:+31202312500'],
    ['+44.(0)20.23125000', 'tel:+442023125000'],
  ])('leaves out the zero of %s', (text, url) => expect(phoneUrl(text)).toBe(url));

  it.each([
    ['(0)30 23125000', 'tel:03023125000'],
    // An Italian number keeps its zero.
    ['+39 06 23125000', 'tel:+390623125000'],
    ['+39 (06) 23125000', 'tel:+390623125000'],
    // The zero of the switchboard.
    ['+49 30 23125 (0)', 'tel:+4930231250'],
    ['+49 30 23125-0', 'tel:+4930231250'],
  ])('keeps the zero of %s', (text, url) => expect(phoneUrl(text)).toBe(url));

  it.each([
    '',
    '12',
    '*21*03023125000#',
    '*#06#',
    '**04*1234*0000#',
    '030%2A23',
    '\uFF0A21\uFF0A030\uFF03',
    '\u0660\u0661\u0662\u0663',
    '030 23125,,1234',
    '03023125000;phone-context=example.org',
    '030 23125 p 12',
    'tel:03023125000',
    'sms:03023125000',
    'javascript:alert(1)',
    '0800-MUSTER',
    '49+30',
    '++49 30 231',
    '030 23125000 (ab 8 Uhr)',
    '030 23125\n000',
    '030 23125\r\n000',
    '030\t23125000',
    '\n03023125000',
    '030\u202823125000',
    '030\u000023125000',
    '030\u202E23125000',
    // Two numbers, also where both together are short enough for one.
    '030 231250 / 0171 392000',
    '030 231250/(0171) 392000',
    '030 231250 / +49 171 392000',
  ])('refuses %j', (text) => expect(phoneUrl(text)).toBeNull());
});

describe('mailUrl', () => {
  it.each([
    ['name@example.org', 'mailto:name@example.org'],
    [' Vor.Name+haus@Mail.Example.org ', 'mailto:Vor.Name%2Bhaus@mail.example.org'],
    ['bad&heizung@example.org', 'mailto:bad%26heizung@example.org'],
    ['post@m\u00FCller.example', 'mailto:post@xn--mller-kva.example'],
  ])('writes to %s as %s', (text, url) => expect(mailUrl(text)).toBe(url));

  it.each([
    '',
    'name',
    '@example.org',
    'name@example',
    'name@127.0.0.1',
    'name@[127.0.0.1]',
    'name@example.org?subject=Hallo',
    'name@example.org?bcc=zwei@example.org',
    'name?bcc=zwei@example.org',
    'name%3Fbcc=zwei@example.org',
    'name%0D%0ABcc:zwei@example.org',
    'name@example.org%0D%0ABcc:zwei@example.org',
    'name@example.org\r\nBcc: zwei@example.org',
    'name@example.org\nzwei@example.org',
    '\nname@example.org',
    'name@example.org\u2028',
    'name@example.org&cc=zwei',
    'name@example.org#x',
    'a@example.org,b@example.org',
    'a@example.org;b@example.org',
    'a,b@example.org',
    'a@b@example.org',
    'Erika <name@example.org>',
    '"na me"@example.org',
    'na me@example.org',
    '.name@example.org',
    'na..me@example.org',
    'mailto:name@example.org',
    'javascript:alert(1)@example.org',
  ])('refuses %j', (text) => expect(mailUrl(text)).toBeNull());
});

describe('websiteUrl', () => {
  it.each([
    ['example.org', 'https://example.org'],
    [' www.Example.org ', 'https://www.example.org'],
    ['http://example.org', 'http://example.org'],
    ['HTTPS://example.org/Kontakt?seite=1#oben', 'https://example.org/Kontakt?seite=1#oben'],
    ['example.org:8080/', 'https://example.org:8080/'],
    ['example.org/@haus', 'https://example.org/@haus'],
    // The path is written out, so no reader takes the rest for a part of the host.
    ['example.org?x=1', 'https://example.org/?x=1'],
    ['example.org#@evil.example', 'https://example.org/#@evil.example'],
    ['http://m\u00FCller.example/', 'http://xn--mller-kva.example/'],
    ['xn--mller-kva.example', 'https://xn--mller-kva.example'],
  ])('opens %s as %s', (text, url) => expect(websiteUrl(text)).toBe(url));

  it.each([
    ['example.org/k\u00FCche', 'https://example.org/k%C3%BCche'],
    ['example.org/k%C3%BCche', 'https://example.org/k%C3%BCche'],
    ['example.org/100%', 'https://example.org/100%25'],
    ['example.org/a\\b"<c>', 'https://example.org/a%5Cb%22%3Cc%3E'],
    ['example.org/\u{1F3E0}\u202E', 'https://example.org/%F0%9F%8F%A0%E2%80%AE'],
    ['example.org/#a#b', 'https://example.org/#a%23b'],
    // Letters that a regex ignoring case takes for "s" and "k".
    ['example.org/\u017F', 'https://example.org/%C5%BF'],
    ['example.org/\u212A', 'https://example.org/%E2%84%AA'],
  ])('encodes the path of %s', (text, url) => expect(websiteUrl(text)).toBe(url));

  it.each([
    '',
    'example',
    'example..org',
    '.example.org',
    '-example.org',
    'example-.org',
    'ex_ample.org',
    `${'a'.repeat(64)}.example`,
    `${'a.'.repeat(130)}example`,
    'javascript:alert(1)',
    'JaVaScRiPt:alert.example.org',
    'java\nscript:alert(1)',
    'javascript://example.org/%0Aalert(1)',
    'data:text/html,<script>alert(1)</script>',
    'file:///etc/hosts',
    'file://example.org/x',
    'content://com.example.org/x',
    'intent://example.org#Intent;scheme=tel;end',
    'ftp://example.org',
    'tel:03023125000',
    'heimro://documents',
    'https:example.org',
    'https:/example.org',
    'https:///example.org',
    '//example.org',
    'https://https://example.org',
    'https://name:wort@example.org',
    'https://name@example.org',
    'name@example.org',
    'example.org:80@evil.example',
    'example.org\\@evil.example',
    'https://example.org\\.evil.example',
    'example.org:80a',
    'example.org:0',
    'example.org:65536',
    'example.org:',
    // Numbers an app may read as another address than they look.
    'http://127.0.0.1/',
    'http://127.1',
    'http://127.0.0.0x1',
    'http://[::1]/',
    // Letters that look like Latin ones, or that a browser maps to others.
    'ex\u0430mple.org',
    'example\u3002org',
    'example.org\u2044evil',
    '\uFF45xample.org',
    '\u0149.example',
    'xn--\u00FC.example',
    'ex\u200Bample.org',
    'example.org/a b',
    'example.org\r\nHost: evil.example',
    'example.org/\n',
    'example.org/\u0000',
    'example.org/\uD83C',
  ])('refuses %j', (text) => expect(websiteUrl(text)).toBeNull());

  it('writes hosts with umlauts as browsers do', () => {
    const letters = Array.from({ length: 0x180 - 0xdf }, (_, i) => String.fromCodePoint(0xdf + i));
    const labels = [
      'b\u00FCcher',
      'stra\u00DFe',
      '\u00F6l-und-w\u00E4rme',
      '\u00FC\u00FC\u00E4\u00F6\u00DF',
      'BR\u00DCCKE',
      // "u" with a separate diaeresis.
      'mu\u0308ller',
      `${'a'.repeat(40)}\u00FC\u017E`,
      ...letters.map((letter) => `a${letter}b${letter}`),
    ];
    const refused = labels.filter((label) => websiteUrl(`${label}.example`) === null);

    // The division sign and the letters a browser maps to others, in both cases.
    expect(refused.map((label) => label.charAt(1))).toEqual(
      Array.from('\u00F7\u0130\u0132\u0133\u013F\u0140\u0149\u017F'),
    );
    for (const label of labels.filter((each) => !refused.includes(each))) {
      expect(websiteUrl(`${label}.example`)).toBe(`https://${domainToASCII(`${label}.example`)}`);
    }
  });

  it('answers fast for a long text', () => {
    expect(websiteUrl(`${'a.'.repeat(100_000)}!`)).toBeNull();
    expect(websiteUrl(`${'\u00FC'.repeat(100_000)}.example`)).toBeNull();
    expect(mailUrl(`${'a.'.repeat(100_000)}@example.org`)).toBeNull();
    expect(phoneUrl(`+49${' '.repeat(100_000)}(0x`)).toBeNull();
    expect(phoneUrl(`030/${'( '.repeat(100_000)}x`)).toBeNull();
  });
});
