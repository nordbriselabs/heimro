import { describe, expect, it } from '@jest/globals';
import { checkBackupManifestCaps } from '@nordbrise/home-core';

import appJson from '../../app.json';
import easJson from '../../eas.json';
import { BACKUP_APP } from '../../services/backup/backup-app';

// The identifier decides the app's data sandbox on iOS and Android. It must never change once a
// build reaches a user: the new app could not see the old database and photos (ADR-0010).
const APP_IDENTIFIER = 'de.nordbriselabs.wallory';

// Merged into the manifest by dependencies, but Wallory needs none of them.
const BLOCKED_ANDROID_PERMISSIONS = [
  'android.permission.READ_EXTERNAL_STORAGE',
  'android.permission.WRITE_EXTERNAL_STORAGE',
  'android.permission.SYSTEM_ALERT_WINDOW',
];

const { expo } = appJson;

describe('app config (ADR-0010)', () => {
  it('uses the same fixed identifier on iOS and Android', () => {
    expect(expo.ios.bundleIdentifier).toBe(APP_IDENTIFIER);
    expect(expo.android.package).toBe(APP_IDENTIFIER);
  });

  // EAS matches the slug against the project on expo.dev, which holds the signing credentials.
  // The app's name changed to Heimro, the slug did not (ADR-0023).
  it('keeps the EAS slug of the existing project', () => {
    expect(expo.slug).toBe('wallory');
  });

  // Unlike the identifier, the URL scheme carries no data: no code and no stored value uses it
  // (no deep links), so it follows the new name before the first external build (ADR-0023 step 8).
  it('registers heimro as the URL scheme', () => {
    expect(expo.scheme).toBe('heimro');
  });

  it('turns off Android Auto Backup, so the own ZIP backup is the only restore path', () => {
    expect(expo.android.allowBackup).toBe(false);
  });

  it('blocks the storage and overlay permissions but keeps INTERNET for Metro', () => {
    expect(expo.android.blockedPermissions).toEqual(
      expect.arrayContaining(BLOCKED_ANDROID_PERMISSIONS),
    );
    expect(expo.android.blockedPermissions).not.toContain('android.permission.INTERNET');
  });
});

describe('app fields of the backup manifest (ADR-0012 §1)', () => {
  /** An empty snapshot: the caps check then only judges the app fields. */
  const EMPTY_SNAPSHOT = { schemaVersion: 1, createdAt: 0, files: [], missingFiles: [] };
  const DATABASE_SIZE = 4096;

  it('takes the identifier and expo.version from app.json', () => {
    expect(BACKUP_APP).toStrictEqual({ id: APP_IDENTIFIER, version: expo.version });
  });

  // home-core's writer refuses an app.version outside its pattern (APP_VERSION_PATTERN), and
  // then every backup would fail, in safe mode too.
  it('has an expo.version and identifier the manifest writer accepts', () => {
    expect(checkBackupManifestCaps(EMPTY_SNAPSHOT, BACKUP_APP, DATABASE_SIZE)).toBeNull();
  });

  it('would notice a version the manifest writer refuses', () => {
    const refused = { ...BACKUP_APP, version: `${expo.version} (42)` };
    expect(() => checkBackupManifestCaps(EMPTY_SNAPSHOT, refused, DATABASE_SIZE)).toThrow();
  });
});

describe('Android minimum version (ADR-0012 §5)', () => {
  it('requires API 26, where expo-file-system renames without copying', () => {
    expect(expo.plugins).toContainEqual([
      'expo-build-properties',
      { android: { minSdkVersion: 26 } },
    ]);
  });
});

describe('Expo Router config', () => {
  // With async routes the root layout's module, which starts the app, could run only after the router
  // read the start link, and `app/+native-intent.ts` would not know the start phase yet (#487, #491).
  // Expo reads the option from the plugin's options and from `extra.router`; nowhere is it needed.
  it('sets asyncRoutes nowhere, which leaves it off on iOS and Android', () => {
    expect(JSON.stringify(appJson)).not.toContain('asyncRoutes');
  });
});

describe('EAS config', () => {
  it('defines the development, preview and production profiles', () => {
    expect(Object.keys(easJson.build)).toEqual(
      expect.arrayContaining(['development', 'preview', 'production']),
    );
  });

  it('builds a development client for internal distribution', () => {
    expect(easJson.build.development).toEqual(
      expect.objectContaining({ developmentClient: true, distribution: 'internal' }),
    );
  });

  it('distributes preview builds internally', () => {
    expect(easJson.build.preview.distribution).toBe('internal');
  });

  it('lets EAS manage the app version remotely', () => {
    expect(easJson.cli.appVersionSource).toBe('remote');
  });

  it('raises the build number for every production build', () => {
    expect(easJson.build.production.autoIncrement).toBe(true);
  });

  // EAS uploads the working tree; uncommitted local files (for example test photos or
  // invoices) must never leave the machine.
  it('builds only from committed files', () => {
    expect(easJson.cli.requireCommit).toBe(true);
  });
});
