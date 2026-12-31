/**
 * Where "Öffnen" of the blocked dialog (ADR-0026 §2 "Blocks"; #178) leads: a blocking item in the
 * trash is shown in the trash, at its group; an active one opens its own screen where it lives.
 * Only the kinds with a screen of their own have a target (Property, Room, Wall, Photo, Contact,
 * Device, Document); for any other kind there is none, and the dialog ends without navigation.
 */
import type { TrashGroupRoot } from '@nordbrise/home-core';

import { photoViewerHref } from '../photos/photo-viewer';
import type { BlockingItem } from './purge-group';

/** The Home tab's property overview: the app has one property, shown there. */
const PROPERTY_ROUTE = '/';
const ROOM_ROUTE = '/room/[roomId]';
const WALL_ROUTE = '/wall/[wallId]';
// Named with the Documents tab, where the lists are: the Home tab has the same paths (#479).
const CONTACT_ROUTE = '/(tabs)/(documents)/documents/contact/[contactId]';
const DEVICE_ROUTE = '/(tabs)/(documents)/documents/device/[deviceId]';
const DOCUMENT_ROUTE = '/(tabs)/(documents)/documents/document/[documentId]';

/** A route the screen opens with `router.push`. */
export type BlockingHref =
  | typeof PROPERTY_ROUTE
  | { readonly pathname: typeof ROOM_ROUTE; readonly params: { readonly roomId: string } }
  | { readonly pathname: typeof WALL_ROUTE; readonly params: { readonly wallId: string } }
  | { readonly pathname: typeof CONTACT_ROUTE; readonly params: { readonly contactId: string } }
  | { readonly pathname: typeof DEVICE_ROUTE; readonly params: { readonly deviceId: string } }
  | { readonly pathname: typeof DOCUMENT_ROUTE; readonly params: { readonly documentId: string } }
  | ReturnType<typeof photoViewerHref>;

/** Where to open a blocking item, discriminated by `kind`. */
export type BlockingTarget =
  /** The item's group in the trash: the trash screen shows that group. */
  | { readonly kind: 'trash-group'; readonly root: TrashGroupRoot }
  /** The screen of an active item. */
  | { readonly kind: 'route'; readonly href: BlockingHref };

/** The target of `item`, or null if no screen shows it. */
export function blockingTarget(item: BlockingItem): BlockingTarget | null {
  if (item.state === 'trashed') {
    return { kind: 'trash-group', root: { entity: item.entity, id: item.id } };
  }
  switch (item.entity) {
    case 'property':
      return { kind: 'route', href: PROPERTY_ROUTE };
    case 'room':
      return { kind: 'route', href: { pathname: ROOM_ROUTE, params: { roomId: item.id } } };
    case 'wall':
      return { kind: 'route', href: { pathname: WALL_ROUTE, params: { wallId: item.id } } };
    case 'photo':
      return { kind: 'route', href: photoViewerHref(item.id) };
    case 'contact':
      return { kind: 'route', href: { pathname: CONTACT_ROUTE, params: { contactId: item.id } } };
    case 'device':
      return { kind: 'route', href: { pathname: DEVICE_ROUTE, params: { deviceId: item.id } } };
    case 'document':
      return { kind: 'route', href: { pathname: DOCUMENT_ROUTE, params: { documentId: item.id } } };
    default:
      return null;
  }
}
