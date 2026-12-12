import { describe, expect, it } from 'vitest';
import { APP_ID_PATTERN, APP_VERSION_PATTERN } from './app-fields';

// What the writer writes and what `backup-newer` shows. A failing test here means the rule
// changed: loosening APP_VERSION_PATTERN widens what the user sees, so review it as such.
describe('app field patterns', () => {
  it('pins the app.version pattern', () => {
    expect(APP_VERSION_PATTERN.source).toBe('^[0-9A-Za-z][0-9A-Za-z.+-]{0,63}$');
    expect(APP_VERSION_PATTERN.flags).toBe('');
  });

  it('pins the app.id pattern', () => {
    expect(APP_ID_PATTERN.source).toBe('^[0-9A-Za-z][0-9A-Za-z._-]{0,254}$');
    expect(APP_ID_PATTERN.flags).toBe('');
  });
});
