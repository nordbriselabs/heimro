import { describe, expect, it } from '@jest/globals';

import { colors, fontSize, MIN_TOUCH_TARGET, radius, spacing } from '../../../features/ui/theme';
import { AA_CONTROL, AA_TEXT, contrast } from '../../../test-support/contrast';

type ColorName = keyof typeof colors;

/** Every surface of the theme with the texts that may stand on it. */
const TEXTS_ON = {
  background: ['text', 'textSecondary', 'textDanger'],
  surface: ['text', 'textSecondary', 'textDanger'],
  surfacePressed: ['text', 'textDanger'],
  surfaceDanger: ['text', 'textDanger'],
  primary: ['textOnPrimary'],
  primaryPressed: ['textOnPrimary'],
  primaryDisabled: ['textOnPrimary'],
} as const satisfies Partial<Record<ColorName, readonly ColorName[]>>;

const BORDERS = ['controlBorder', 'controlBorderSelected', 'controlBorderInvalid'] as const;

const textPairs = Object.entries(TEXTS_ON).flatMap(([surface, texts]) =>
  texts.map((text) => [text, surface as keyof typeof TEXTS_ON] as const),
);

describe('the colours', () => {
  it.each(textPairs)('%s on %s reaches 4.5:1', (text, surface) => {
    expect(contrast(colors[text], colors[surface])).toBeGreaterThanOrEqual(AA_TEXT);
  });

  it.each(BORDERS)('%s reaches 3:1 on the background and the surface', (border) => {
    expect(contrast(colors[border], colors.background)).toBeGreaterThanOrEqual(AA_CONTROL);
    expect(contrast(colors[border], colors.surface)).toBeGreaterThanOrEqual(AA_CONTROL);
  });

  it('are all checked above, so a new one cannot be left out', () => {
    const checked = new Set<string>([...textPairs.flat(), ...BORDERS]);
    expect(Object.keys(colors).filter((name) => !checked.has(name))).toEqual([]);
  });
});

it('holds the values of the accepted design (#634)', () => {
  expect(colors).toMatchObject({
    text: '#0F1112',
    textSecondary: '#686E72',
    surface: '#F1F2F3',
    background: '#FFFFFF',
  });
  expect(fontSize).toMatchObject({ title: 34, section: 20, entry: 17, detail: 15, caption: 14 });
  expect(spacing.pageEdge).toBe(20);
  expect(radius.image).toBe(22);
  expect(radius.control).toBe(MIN_TOUCH_TARGET / 2);
  expect(MIN_TOUCH_TARGET).toBeGreaterThanOrEqual(48);
});
