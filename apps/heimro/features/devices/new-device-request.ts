/** "Neues Gerät" in the form of a document (#475); see `newEntityRequest`. */
import type { Device } from '@nordbrise/home-core';
import { router } from 'expo-router';

import { newEntityRequest } from '../navigation/new-entity-request';

/** For the form that asks, and for "Gerät anlegen", which answers. */
export const { useRequest: useNewDeviceRequest, deliver: deliverNewDevice } =
  newEntityRequest<Device>((params) => router.push({ pathname: '/documents/device/new', params }));
