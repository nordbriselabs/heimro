import { describe, expect, it, jest } from '@jest/globals';
import type { Property } from '@nordbrise/home-core';
import { render, screen } from '@testing-library/react-native';
import { Text } from 'react-native';

import type { DataAccess } from '../../../services/data-access/data-access';
import {
  DataAccessProvider,
  MissingDataAccessProviderError,
  useDataAccess,
} from '../../../services/data-access/data-access-context';
import type { Repositories } from '../../../services/data-access/guarded-repositories';

const PROPERTY_ID = '019a0000-0000-7000-8000-000000000001';

/** Synthetic test data. */
const PROPERTY: Property = {
  id: PROPERTY_ID,
  name: 'Testhaus Lindenweg',
  address: null,
  coverPhotoId: null,
  createdAt: 1_795_107_600_000,
  updatedAt: 1_795_107_600_000,
  deletedAt: null,
};

/** Only the Property repository is used here; every other repository must stay untouched. */
function readyAccess(findById: (id: string) => Property | null): DataAccess {
  const untouched = new Proxy(
    {},
    {
      get() {
        throw new Error('the test screen uses only the Property repository');
      },
    },
  );
  const repositories = {
    property: {
      findById: jest.fn(findById),
      list: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
    },
    floor: untouched,
    room: untouched,
    wall: untouched,
    photo: untouched,
  } as unknown as Repositories;
  return { kind: 'ready', repositories, newId: () => PROPERTY_ID };
}

/**
 * A test screen as a real one would be: it reads one Property through the context. Its texts are
 * test markers, not UI texts, so they do not go through i18n.
 */
function PropertyNameScreen({ propertyId }: { readonly propertyId: string }) {
  const access = useDataAccess();
  if (access.kind !== 'ready') return <Text>{`unavailable: ${access.reason}`}</Text>;
  const property = access.repositories.property.findById(propertyId);
  return <Text>{property === null ? 'not found' : property.name}</Text>;
}

describe('DataAccessProvider and useDataAccess', () => {
  it('lets a screen read a Property through the context', async () => {
    const access = readyAccess((id) => (id === PROPERTY_ID ? PROPERTY : null));

    await render(
      <DataAccessProvider value={access}>
        <PropertyNameScreen propertyId={PROPERTY_ID} />
      </DataAccessProvider>,
    );

    expect(screen.getByText('Testhaus Lindenweg')).toBeOnTheScreen();
    if (access.kind !== 'ready') throw new Error('expected a ready data access');
    expect(access.repositories.property.findById).toHaveBeenCalledWith(PROPERTY_ID);
  });

  it('gives a screen no repositories when the database is not ready', async () => {
    let seen: DataAccess | undefined;
    function Probe() {
      seen = useDataAccess();
      return null;
    }

    await render(
      <DataAccessProvider value={{ kind: 'unavailable', reason: 'migration-failed' }}>
        <Probe />
      </DataAccessProvider>,
    );

    expect(seen).toEqual({ kind: 'unavailable', reason: 'migration-failed' });
  });

  it('fails loudly outside a provider instead of looking like a failed start', async () => {
    let thrown: unknown;
    function Probe() {
      try {
        useDataAccess();
      } catch (error) {
        thrown = error;
      }
      return null;
    }

    await render(<Probe />);

    expect(thrown).toBeInstanceOf(MissingDataAccessProviderError);
    expect(thrown).toMatchObject({ code: 'missingDataAccessProvider' });
  });
});
