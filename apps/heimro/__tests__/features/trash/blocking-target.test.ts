// Where "Öffnen" of the blocked dialog leads (#178): a trashed item to its group in the trash, an
// active Property, Room, Wall, Photo, Contact, Device or Document to its screen, any other kind
// nowhere. That the pages open is tested in records-trash.test.tsx.
import { describe, expect, it } from '@jest/globals';
import type { SyncedEntity } from '@nordbrise/home-core';

import { blockingTarget } from '../../../features/trash/blocking-target';

const ID = '019a0000-0000-7000-8000-000000000009';

describe('blockingTarget', () => {
  it.each<SyncedEntity>(['room', 'photo', 'material', 'event_photo'])(
    'shows a trashed %s at its group in the trash',
    (entity) => {
      expect(blockingTarget({ state: 'trashed', entity, id: ID })).toEqual({
        kind: 'trash-group',
        root: { entity, id: ID },
      });
    },
  );

  it.each([
    ['property', '/'],
    ['room', { pathname: '/room/[roomId]', params: { roomId: ID } }],
    ['wall', { pathname: '/wall/[wallId]', params: { wallId: ID } }],
    ['photo', { pathname: '/photo/[photoId]', params: { photoId: ID } }],
    [
      'contact',
      {
        pathname: '/(tabs)/(documents)/documents/contact/[contactId]',
        params: { contactId: ID },
      },
    ],
    [
      'device',
      { pathname: '/(tabs)/(documents)/documents/device/[deviceId]', params: { deviceId: ID } },
    ],
    [
      'document',
      {
        pathname: '/(tabs)/(documents)/documents/document/[documentId]',
        params: { documentId: ID },
      },
    ],
  ] as const)('opens an active %s on its screen', (entity, href) => {
    expect(blockingTarget({ state: 'active', entity, id: ID })).toEqual({ kind: 'route', href });
  });

  it.each<SyncedEntity>(['floor', 'material', 'reminder', 'annotation', 'photo_alignment'])(
    'has no target for an active %s, which has no screen',
    (entity) => {
      expect(blockingTarget({ state: 'active', entity, id: ID })).toBeNull();
    },
  );
});
