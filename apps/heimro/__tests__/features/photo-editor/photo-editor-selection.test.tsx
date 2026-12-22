// Selecting, moving and deleting a marking in the photo editor (#222) without a navigator: the
// repositories are an in-memory store whose `annotation.update` changes a marking like the real
// one (all or nothing) or fails as queued, and whose trash takes a marking out; taps and drags are
// driven with the gesture handler's own `fireGestureHandler`, dialogs with the `Alert` spy. Here:
// the mode switch, the hit zone at every zoom, a move saved when the finger lifts, what a failed
// move shows, the confirmed delete into the trash, and that the photo file stays byte-identical.
// Synthetic data only.
import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import {
  DatabaseError,
  type Annotation,
  type AnnotationPatch,
  type CascadeRoot,
  type EntityId,
} from '@nordbrise/home-core';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { State } from 'react-native-gesture-handler';
import { fireGestureHandler, getByGestureTestId } from 'react-native-gesture-handler/jest-utils';

import {
  SELECTED_OUTLINE_COLOR,
  markingTestId,
} from '../../../features/photo-editor/marking-layer';
import {
  EDITOR_CONTENT_TEST_ID,
  EDITOR_GESTURE_IDS,
} from '../../../features/photo-editor/photo-editor-canvas';
import {
  PhotoEditorScreen,
  withSavedMarkings,
} from '../../../features/photo-editor/photo-editor-screen';
import type { ReadyDataAccess } from '../../../services/data-access/data-access';
import { DataAccessProvider } from '../../../services/data-access/data-access-context';
import type { Repositories } from '../../../services/data-access/guarded-repositories';
import { spyOnAlert, type AlertSpy } from '../../../test-support/alert-spy';
import { syntheticAnnotation, syntheticPhoto } from '../../../test-support/fake-read-access';
import { syntheticJpeg } from '../../../test-support/synthetic-jpeg';

jest.mock('expo-router', () => ({
  router: { push: jest.fn(), back: jest.fn(), dismissTo: jest.fn(), setParams: jest.fn() },
  useFocusEffect: jest.requireActual<typeof import('../../../test-support/fake-focus')>(
    '../../../test-support/fake-focus',
  ).fakeUseFocusEffect,
}));

// An in-memory file system: `files` maps a URI to its bytes, and every call is recorded. A write,
// delete, move or copy changes `files` as on a device, so a photo file the editor touched would no
// longer hold its bytes.
jest.mock('expo-file-system', () => {
  const calls: string[] = [];
  const files = new Map<string, Uint8Array>();
  const uriOf = (parts: readonly unknown[]): string =>
    parts
      .map((part) =>
        typeof part === 'object' && part !== null ? (part as { uri: string }).uri : String(part),
      )
      .join('/');
  class File {
    readonly uri: string;
    constructor(...parts: unknown[]) {
      this.uri = uriOf(parts);
      calls.push(`new File ${this.uri}`);
    }
    get exists(): boolean {
      calls.push(`exists ${this.uri}`);
      return files.has(this.uri);
    }
    bytesSync(): Uint8Array {
      calls.push(`bytesSync ${this.uri}`);
      return Uint8Array.from(files.get(this.uri) ?? []);
    }
    write(content: Uint8Array | string): void {
      calls.push(`write ${this.uri}`);
      // A text write replaces the bytes as well; its exact encoding does not matter here.
      files.set(
        this.uri,
        typeof content === 'string'
          ? Uint8Array.from(content, (char) => char.charCodeAt(0) & 0xff)
          : Uint8Array.from(content),
      );
    }
    create(): void {
      calls.push(`create ${this.uri}`);
      files.set(this.uri, new Uint8Array());
    }
    delete(): void {
      calls.push(`delete ${this.uri}`);
      files.delete(this.uri);
    }
    move(target: { uri: string }): void {
      calls.push(`move ${this.uri} ${target.uri}`);
      const bytes = files.get(this.uri);
      files.delete(this.uri);
      if (bytes !== undefined) files.set(target.uri, bytes);
    }
    copy(target: { uri: string }): void {
      calls.push(`copy ${this.uri} ${target.uri}`);
      const bytes = files.get(this.uri);
      if (bytes !== undefined) files.set(target.uri, Uint8Array.from(bytes));
    }
  }
  return {
    calls,
    files,
    File,
    Directory: File,
    Paths: { document: { uri: 'file:///document/' } },
  };
});

// The shape elements as plain host elements that keep their props, as in
// `photo-editor-screen.test.tsx`.
jest.mock('react-native-svg', () => {
  const { createElement } = jest.requireActual<typeof import('react')>('react');
  const host =
    (name: string) =>
    (props: Record<string, unknown>): unknown =>
      createElement(name, props);
  return {
    Svg: host('Svg'),
    G: host('G'),
    Line: host('Line'),
    Polyline: host('Polyline'),
    Circle: host('Circle'),
  };
});

const WALL_ID = '01900000-0000-7000-8000-000000000002';

// 1600 × 1200 px: on the 400 × 800 frame it fills the width, 300 pt high, 250 pt from the top.
const PHOTO = syntheticPhoto('01900000-0000-7000-8000-0000000000a1', WALL_ID);
// Across the middle of the photo: y = 400 pt on the screen, also zoomed around the centre.
const POWER_LINE = syntheticAnnotation('01900000-0000-7000-8000-0000000000b1', PHOTO.id);
// At (200, 325) pt unzoomed, at (200, 250) pt at zoom 2.
const GAS_VALVE = syntheticAnnotation('01900000-0000-7000-8000-0000000000b2', PHOTO.id, {
  kind: 'point',
  utilityType: 'gas',
  points: [{ x: 0.5, y: 0.25 }],
  label: 'Ventil',
});

/** The photo file's bytes, synthetic, as stored on the device. */
const PHOTO_BYTES = syntheticJpeg({ width: 1600, height: 1200 });

/** The drawing layer is hidden from screen readers, so queries include it. */
const HIDDEN = { includeHiddenElements: true } as const;

const resolveUri = (filePath: string): string | null => `file:///document/data/files/${filePath}`;

const WRITE_FAILED = new DatabaseError({
  code: 'write-failed',
  entity: 'annotation',
  step: 'statement',
  reason: 'error',
});
const COMMIT_FAILED = new DatabaseError({
  code: 'write-failed',
  entity: null,
  step: 'commit',
  reason: 'error',
});
const ROLLBACK_FAILED = new DatabaseError({ code: 'rollback-failed' });

/** How the next `annotation.update` fails: before storing, or after (a commit that landed). */
type QueuedUpdate =
  | { readonly kind: 'throw'; readonly error: unknown }
  | { readonly kind: 'landThenFail'; readonly error: unknown };

/** A store of markings over `PHOTO`, with a trash that takes a marking out. */
function fakeSelectionStore(initial: readonly Annotation[]) {
  let stored: Annotation[] = [...initial];
  const trashed: Annotation[] = [];
  const queued: QueuedUpdate[] = [];
  const updates: { id: EntityId; patch: AnnotationPatch }[] = [];
  const trashCalls: string[] = [];

  const update: Repositories['annotation']['update'] = (id, patch) => {
    updates.push({ id, patch });
    const failure = queued.shift();
    if (failure?.kind === 'throw') throw failure.error;
    const current = stored.find((marking) => marking.id === id);
    if (current === undefined) {
      throw new DatabaseError({ code: 'entity-deleted', entity: 'annotation', id });
    }
    const changed: Annotation = { ...current, points: patch.points ?? current.points };
    stored = stored.map((marking) => (marking.id === id ? changed : marking));
    if (failure?.kind === 'landThenFail') throw failure.error;
    return { ok: true, value: changed };
  };

  const repositories = {
    // Only a read: any write of the photo would fail as "not a function".
    photo: { findById: (id: EntityId) => (id === PHOTO.id ? PHOTO : null) },
    annotation: {
      listByPhoto: (photoId: EntityId) =>
        stored
          .filter((marking) => marking.photoId === photoId)
          .map((annotation) => ({ status: 'valid' as const, annotation })),
      create: () => {
        throw new Error('test: no marking is drawn here');
      },
      update,
    },
    // No distances here (#224); the editor reads them with every marking.
    measurement: { listByAnnotation: () => [] },
    // The photo has no reference measure here (#223, photo-editor-calibration.test.tsx).
    calibration: { getByPhoto: () => null },
    // The notice before the first drawing was confirmed (#286, first-drawing-notice.test.tsx).
    hint: { isSeen: () => true },
    trash: {
      countCascade: (root: CascadeRoot) => {
        trashCalls.push(`count ${root.entity} ${root.id}`);
        return { measurement: 1 };
      },
      moveToTrash: (root: CascadeRoot) => {
        trashCalls.push(`move ${root.entity} ${root.id}`);
        const marking = stored.find((candidate) => candidate.id === root.id);
        if (marking !== undefined) trashed.push(marking);
        stored = stored.filter((candidate) => candidate.id !== root.id);
        return { measurement: 1 };
      },
    },
  };
  const access: ReadyDataAccess = {
    kind: 'ready',
    // Only the listed methods exist; the cast is the point of a partial fake.
    repositories: repositories as unknown as Repositories,
    newId: () => {
      throw new Error('test: no ID is needed here');
    },
  };
  return {
    access,
    updates,
    trashCalls,
    stored: () => [...stored],
    trashed: () => [...trashed],
    queue: (failure: QueuedUpdate) => queued.push(failure),
  };
}

type Store = ReturnType<typeof fakeSelectionStore>;

let store: Store;
let alerts: AlertSpy;

async function renderEditor(initial: readonly Annotation[] = [POWER_LINE, GAS_VALVE]) {
  store = fakeSelectionStore(initial);
  await render(
    <DataAccessProvider value={store.access}>
      <PhotoEditorScreen photoId={PHOTO.id} resolveUri={resolveUri} />
    </DataAccessProvider>,
  );
  await fireEvent(screen.getByTestId(EDITOR_CONTENT_TEST_ID).parent as never, 'layout', {
    nativeEvent: { layout: { x: 0, y: 0, width: 400, height: 800 } },
  });
}

/** A single tap at `x`/`y` in the frame. */
async function tap(x: number, y: number) {
  await act(() => {
    fireGestureHandler(getByGestureTestId(EDITOR_GESTURE_IDS.tap), [
      { state: State.BEGAN, x, y },
      { state: State.ACTIVE, x, y },
      { state: State.END, x, y },
    ]);
  });
}

/** A one-finger drag from `x`/`y` by `dx`/`dy`, ending with `end`. */
async function drag(
  x: number,
  y: number,
  dx: number,
  dy: number,
  end: (typeof State)[keyof typeof State] = State.END,
) {
  await act(() => {
    fireGestureHandler(getByGestureTestId(EDITOR_GESTURE_IDS.pan), [
      { state: State.BEGAN, x, y, translationX: 0, translationY: 0 },
      { state: State.ACTIVE, x, y, translationX: 0, translationY: 0 },
      { state: State.ACTIVE, x: x + dx, y: y + dy, translationX: dx, translationY: dy },
      { state: end, x: x + dx, y: y + dy, translationX: dx, translationY: dy },
    ]);
  });
}

async function pinch(scale: number) {
  await act(() => {
    fireGestureHandler(getByGestureTestId(EDITOR_GESTURE_IDS.pinch), [
      { state: State.BEGAN, scale: 1 },
      { state: State.ACTIVE, scale: 1 },
      { state: State.ACTIVE, scale },
      { state: State.END, scale },
    ]);
  });
}

async function choose(name: string) {
  await fireEvent.press(screen.getByRole('radio', { name }));
}

async function press(name: string) {
  await fireEvent.press(screen.getByRole('button', { name }));
}

/** A rendered element as far as these tests walk it. */
interface Node {
  readonly props: Record<string, unknown>;
  readonly children: readonly (Node | string)[];
}

/** Every element below `node`, depth first. */
function descendants(node: Node): Node[] {
  return node.children.flatMap((child) =>
    typeof child === 'string' ? [] : [child, ...descendants(child)],
  );
}

/** The shapes drawn for the marking `id`, or none if it is not drawn. */
function shapes(id: string): Node[] {
  const group = screen.queryByTestId(markingTestId(id), HIDDEN) as unknown as Node | null;
  return group === null ? [] : descendants(group);
}

/** Whether the marking `id` is drawn with the white outline of the selection. */
function outlined(id: string): boolean {
  return shapes(id)[0]?.props.stroke === SELECTED_OUTLINE_COLOR;
}

/** The `y1` of the line marking `id` in photo pixels. */
function lineY(id: string): unknown {
  return shapes(id)[0]?.props.y1;
}

const SELECTED_LINE =
  'Ausgewählt: Strom, Linie. Zum Verschieben mit einem Finger ziehen. Beim Loslassen wird die neue Lage gespeichert.';
const HINT = 'Auf eine Markierung tippen, um sie auszuwählen.';

/** Switches to "Auswählen" and selects the power line. */
async function selectLine() {
  await choose('Auswählen');
  await tap(200, 410);
}

describe('withSavedMarkings with moves (#222)', () => {
  it('puts a moved marking in its place and a new one at the end, the latest save winning', () => {
    const moved = {
      ...POWER_LINE,
      points: [
        { x: 0, y: 0.6 },
        { x: 1, y: 0.6 },
      ],
    };
    const movedAgain = {
      ...POWER_LINE,
      points: [
        { x: 0, y: 0.7 },
        { x: 1, y: 0.7 },
      ],
    };
    const added = syntheticAnnotation('01900000-0000-7000-8000-0000000000c1', PHOTO.id);

    expect(withSavedMarkings([POWER_LINE, GAS_VALVE], [moved, added, movedAgain])).toEqual([
      movedAgain,
      GAS_VALVE,
      added,
    ]);
  });
});

describe('selecting a marking in the photo editor', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    alerts = spyOnAlert();
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('draws by default and selects only in the mode "Auswählen"', async () => {
    await renderEditor();

    expect(screen.getByRole('radio', { name: 'Zeichnen' })).toBeChecked();
    await tap(200, 410);
    expect(outlined(POWER_LINE.id)).toBe(false);

    await choose('Auswählen');
    expect(screen.getByText(HINT)).toBeVisible();
    expect(screen.queryByText('Leitung einzeichnen')).toBeNull();

    await tap(200, 410);

    expect(screen.getByText(SELECTED_LINE)).toBeVisible();
    expect(outlined(POWER_LINE.id)).toBe(true);
    expect(outlined(GAS_VALVE.id)).toBe(false);
  });

  it('selects the nearest marking within the hit zone, and nothing beside it', async () => {
    await renderEditor();
    await choose('Auswählen');

    await tap(200, 340);
    expect(screen.getByText(/^Ausgewählt: Gas, Punkt\./)).toBeVisible();
    expect(outlined(GAS_VALVE.id)).toBe(true);

    await tap(200, 380);
    expect(outlined(POWER_LINE.id)).toBe(true);
    expect(outlined(GAS_VALVE.id)).toBe(false);

    await tap(200, 500);
    expect(screen.getByText(HINT)).toBeVisible();
    expect(outlined(POWER_LINE.id)).toBe(false);
  });

  it('keeps the hit zone the same on the screen when zoomed', async () => {
    await renderEditor();
    await choose('Auswählen');
    await pinch(2);

    // At zoom 2 the gas valve lies at (200, 250) pt.
    await tap(200, 265);
    expect(outlined(GAS_VALVE.id)).toBe(true);

    await tap(100, 425);
    expect(screen.getByText(HINT)).toBeVisible();
    await tap(100, 415);
    expect(outlined(POWER_LINE.id)).toBe(true);
  });

  it('switches to "Auswählen" only between strokes, and back clears the selection', async () => {
    await renderEditor();
    await choose('Kaltwasser');
    await tap(100, 325);

    expect(screen.getByRole('radio', { name: 'Auswählen' })).toBeDisabled();

    await press('Verwerfen');
    await selectLine();
    await choose('Zeichnen');

    expect(outlined(POWER_LINE.id)).toBe(false);
    expect(screen.getByText('Leitung einzeichnen')).toBeVisible();
  });

  it('lifts the selection with "Auswahl aufheben"', async () => {
    await renderEditor();
    await selectLine();

    await press('Auswahl aufheben');

    expect(screen.getByText(HINT)).toBeVisible();
    expect(outlined(POWER_LINE.id)).toBe(false);
  });
});

describe('moving a marking in the photo editor', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    alerts = spyOnAlert();
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('saves the moved points once, when the finger lifts', async () => {
    await renderEditor();
    await selectLine();

    // 30 pt down on a photo 300 pt high: a tenth of it.
    await drag(200, 400, 0, 30);

    expect(store.updates).toHaveLength(1);
    const [saved] = store.updates;
    expect(saved?.id).toBe(POWER_LINE.id);
    expect(Object.keys(saved?.patch ?? {})).toEqual(['points']);
    expect(saved?.patch.points?.[0]?.y).toBeCloseTo(0.6, 12);
    expect(saved?.patch.points?.[1]?.x).toBe(1);
    expect(lineY(POWER_LINE.id) as number).toBeCloseTo(720, 6);
    expect(outlined(POWER_LINE.id)).toBe(true);
    expect(store.stored().find((marking) => marking.id === GAS_VALVE.id)).toEqual(GAS_VALVE);
  });

  it('moves less on the photo when zoomed: the finger stays on the marking', async () => {
    await renderEditor();
    await choose('Auswählen');
    await pinch(2);
    await tap(100, 405);

    await drag(100, 400, 0, 30);

    expect(store.updates[0]?.patch.points?.[0]?.y).toBeCloseTo(0.55, 12);
  });

  it('pans the photo for a drag beside the selected marking, and moves nothing', async () => {
    await renderEditor();
    await selectLine();

    await drag(200, 330, 0, 30);
    await drag(200, 500, 0, 30);

    expect(store.updates).toEqual([]);
    expect(lineY(POWER_LINE.id)).toBe(600);
  });

  it('saves nothing for a cancelled drag and shows the marking where it was', async () => {
    await renderEditor();
    await selectLine();

    await drag(200, 400, 0, 30, State.CANCELLED);

    expect(store.updates).toEqual([]);
    expect(lineY(POWER_LINE.id)).toBe(600);
  });

  it('saves nothing for a drag that ends where it began', async () => {
    await renderEditor();
    await selectLine();

    await act(() => {
      fireGestureHandler(getByGestureTestId(EDITOR_GESTURE_IDS.pan), [
        { state: State.BEGAN, x: 200, y: 400, translationX: 0, translationY: 0 },
        { state: State.ACTIVE, x: 200, y: 400, translationX: 0, translationY: 0 },
        { state: State.ACTIVE, x: 200, y: 430, translationX: 0, translationY: 30 },
        { state: State.ACTIVE, x: 200, y: 400, translationX: 0, translationY: 0 },
        { state: State.END, x: 200, y: 400, translationX: 0, translationY: 0 },
      ]);
    });

    expect(store.updates).toEqual([]);
    expect(lineY(POWER_LINE.id)).toBe(600);
  });

  it('moves nothing without a selection', async () => {
    await renderEditor();
    await choose('Auswählen');

    await drag(200, 400, 0, 30);

    expect(store.updates).toEqual([]);
  });

  it('keeps a failed move shown with its message, and "Erneut versuchen" saves the same points', async () => {
    await renderEditor();
    await selectLine();
    store.queue({ kind: 'throw', error: WRITE_FAILED });

    await drag(200, 400, 0, 30);

    expect(screen.getByText('Nicht gespeichert')).toBeOnTheScreen();
    expect(
      screen.getByText(
        'Die neue Lage ist nicht gespeichert, die anderen Markierungen sind unverändert. Erneut versuchen oder das Verschieben verwerfen.',
      ),
    ).toBeOnTheScreen();
    expect(lineY(POWER_LINE.id) as number).toBeCloseTo(720, 6);
    expect(store.stored()).toEqual([POWER_LINE, GAS_VALVE]);
    // While it waits, nothing else is selected, moved or deleted.
    expect(screen.queryByRole('button', { name: 'Markierung löschen' })).toBeNull();
    expect(screen.getByRole('radio', { name: 'Zeichnen' })).toBeDisabled();
    await tap(200, 330);
    expect(outlined(GAS_VALVE.id)).toBe(false);

    await press('Erneut versuchen');

    expect(store.updates).toHaveLength(2);
    expect(store.updates[1]?.patch).toEqual(store.updates[0]?.patch);
    expect(screen.queryByText('Nicht gespeichert')).toBeNull();
    expect(lineY(POWER_LINE.id) as number).toBeCloseTo(720, 6);
  });

  it('shows the marking where it is stored after "Verschieben verwerfen"', async () => {
    await renderEditor();
    await selectLine();
    store.queue({ kind: 'throw', error: WRITE_FAILED });
    await drag(200, 400, 0, 30);

    await press('Verschieben verwerfen');

    expect(screen.queryByText('Nicht gespeichert')).toBeNull();
    expect(lineY(POWER_LINE.id)).toBe(600);
    expect(store.updates).toHaveLength(1);
  });

  it('reads what is stored after an uncertain move', async () => {
    await renderEditor();
    await selectLine();
    store.queue({ kind: 'landThenFail', error: COMMIT_FAILED });
    await drag(200, 400, 0, 30);

    expect(screen.getByText('Speichern nicht bestätigt')).toBeOnTheScreen();
    // Whether the move landed is open: no way to drop it, and no claim that it is not stored.
    expect(screen.queryByRole('button', { name: 'Verschieben verwerfen' })).toBeNull();
    expect(screen.queryByText(/^Die neue Lage ist nicht gespeichert/)).toBeNull();

    await press('Neu laden');

    expect(screen.queryByText('Speichern nicht bestätigt')).toBeNull();
    expect(lineY(POWER_LINE.id) as number).toBeCloseTo(720, 6);
    expect(store.updates).toHaveLength(1);
  });

  it('saves nothing more after a failed rollback', async () => {
    await renderEditor();
    await selectLine();
    store.queue({ kind: 'throw', error: ROLLBACK_FAILED });
    await drag(200, 400, 0, 30);

    expect(screen.queryByRole('button', { name: 'Erneut versuchen' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Verschieben verwerfen' })).toBeNull();
    expect(screen.getByRole('radio', { name: 'Zeichnen' })).toBeDisabled();

    await drag(200, 400, 0, 30);
    await tap(200, 330);

    expect(store.updates).toHaveLength(1);
    expect(outlined(GAS_VALVE.id)).toBe(false);
  });
});

describe('deleting a marking in the photo editor', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    alerts = spyOnAlert();
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('asks first, then moves the marking with its measurements to the trash', async () => {
    await renderEditor();
    await selectLine();

    await press('Markierung löschen');

    expect(alerts.last().title).toBe('„Strom, Linie“ löschen?');
    expect(alerts.last().message).toBe(
      'Die Markierung kommt mit ihren Maßen in den Papierkorb: 1 Maß. Das Foto bleibt unverändert. Vom Papierkorb aus lässt sich alles wiederherstellen.',
    );
    expect(store.trashCalls).toEqual([`count annotation ${POWER_LINE.id}`]);

    await alerts.press('Löschen');

    expect(store.trashCalls).toEqual([
      `count annotation ${POWER_LINE.id}`,
      `move annotation ${POWER_LINE.id}`,
    ]);
    expect(store.trashed()).toEqual([POWER_LINE]);
    expect(shapes(POWER_LINE.id)).toEqual([]);
    expect(screen.queryByText('Strom: 1 Markierung')).toBeNull();
    expect(screen.getByText('Gas: 1 Markierung')).toBeOnTheScreen();
    expect(screen.getByText(HINT)).toBeVisible();
  });

  it('writes nothing after "Abbrechen"', async () => {
    await renderEditor();
    await selectLine();
    await press('Markierung löschen');

    await alerts.press('Abbrechen');

    expect(store.trashCalls).toEqual([`count annotation ${POWER_LINE.id}`]);
    expect(store.stored()).toEqual([POWER_LINE, GAS_VALVE]);
    expect(outlined(POWER_LINE.id)).toBe(true);
  });

  it('offers no delete without a selection', async () => {
    await renderEditor();
    await choose('Auswählen');

    expect(screen.queryByRole('button', { name: 'Markierung löschen' })).toBeNull();
  });
});

describe('the original photo', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    alerts = spyOnAlert();
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('stays byte-identical, its row unchanged, through select, move and delete', async () => {
    const fileSystem = jest.requireMock<{
      calls: string[];
      files: Map<string, Uint8Array>;
    }>('expo-file-system');
    const uri = resolveUri(PHOTO.filePath) ?? '';
    // The stored file holds its own copy, so only a write through the file system changes it.
    fileSystem.files.set(uri, Uint8Array.from(PHOTO_BYTES));
    fileSystem.calls.length = 0;
    const rowBefore = structuredClone(PHOTO);
    await renderEditor();

    await selectLine();
    await drag(200, 400, 0, 30);
    await press('Markierung löschen');
    await alerts.press('Löschen');

    expect(store.updates).toHaveLength(1);
    expect(store.trashed()).toHaveLength(1);
    expect(fileSystem.calls).toEqual([]);
    expect([...fileSystem.files.keys()]).toEqual([uri]);
    const after = fileSystem.files.get(uri) ?? new Uint8Array();
    expect(after).toHaveLength(PHOTO_BYTES.length);
    expect(after.every((byte, index) => byte === PHOTO_BYTES[index])).toBe(true);
    expect(PHOTO).toEqual(rowBefore);
  });

  it('would notice a write: the fake file system changes the bytes of a written file', () => {
    const fileSystem = jest.requireMock<{
      files: Map<string, Uint8Array>;
      File: new (uri: string) => { write: (bytes: Uint8Array) => void };
    }>('expo-file-system');
    const uri = 'file:///document/test-only.jpg';
    fileSystem.files.set(uri, Uint8Array.from(PHOTO_BYTES));

    new fileSystem.File(uri).write(Uint8Array.from([0xff, 0xd8]));

    expect(fileSystem.files.get(uri)).toEqual(Uint8Array.from([0xff, 0xd8]));
    fileSystem.files.delete(uri);
  });
});
