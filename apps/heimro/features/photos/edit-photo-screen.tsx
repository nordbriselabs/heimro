/**
 * "Foto bearbeiten" for the Photo the route names (spec F2; #190), reached from the wall detail.
 * The fields start with the stored note and stage; after saving, the screen goes back to the wall
 * detail, which reads again and shows the Photo in its new stage. "Abbrechen" goes back without
 * writing.
 */
import type { Photo } from '@nordbrise/home-core';
import { router } from 'expo-router';

import type { ReadyDataAccess } from '../../services/data-access/data-access';
import type { FindEntity, RouteParam } from '../objects/route-entity';
import { RouteEntityScreen } from '../objects/route-entity-screen';
import { readStoredPhotoEdit, recheckPhotoEdit, savePhotoEdit } from './edit-photo';
import { EditPhotoForm } from './edit-photo-form';

/** The route of "Foto bearbeiten"; `photoId` is filled in with the Photo's. */
const EDIT_PHOTO_ROUTE = '/photo/edit';

/** Where the wall detail's "Bearbeiten" of the Photo `photoId` leads. */
export function editPhotoHref(photoId: string) {
  return { pathname: EDIT_PHOTO_ROUTE, params: { photoId } } as const;
}

/**
 * Module level, so the screen's lookup runs once per ID, not on every render. Null for a label
 * photo too: it belongs to its material and has neither a building stage nor a note (ADR-0062).
 */
const findPhoto: FindEntity<Photo> = (repositories, id) => {
  const photo = repositories.photo.findById(id);
  return photo?.stage === 'label' ? null : photo;
};

/** Props of `EditPhotoScreen`. */
export interface EditPhotoScreenProps {
  /** The route's `photoId`, as `useLocalSearchParams` hands it over. */
  readonly photoId: RouteParam;
}

/** The form with the Photo's note and stage, or why it cannot be shown. */
export function EditPhotoScreen({ photoId }: EditPhotoScreenProps) {
  return (
    <RouteEntityScreen
      param={photoId}
      find={findPhoto}
      notFound={{ title: 'routeEntity.photo.notFoundTitle', message: 'routeEntity.photo.notFound' }}
      // A form keeps its input and its outcome: no read on return may replace it.
      reloadOnReturn={false}
    >
      {(photo, access) => <PhotoEditor photo={photo} access={access} />}
    </RouteEntityScreen>
  );
}

function PhotoEditor({
  photo,
  access,
}: {
  readonly photo: Photo;
  readonly access: ReadyDataAccess;
}) {
  return (
    <EditPhotoForm
      photo={photo}
      save={(input) => savePhotoEdit(access.repositories, { photoId: photo.id, ...input })}
      recheck={(input) => recheckPhotoEdit(access.repositories, { photoId: photo.id, ...input })}
      readStored={() => readStoredPhotoEdit(access.repositories, photo.id)}
      leave={() => router.back()}
      cancel={() => router.back()}
    />
  );
}
