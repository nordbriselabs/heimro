// The look of the shared form parts (#634): in every state the text keeps AA contrast on its own
// surface, a control is at least 48 high, and it grows with a large system font.
import { describe, expect, it, jest } from '@jest/globals';
import { DatabaseError } from '@nordbrise/home-core';
import { fireEvent, render, screen } from '@testing-library/react-native';
import { StyleSheet, type TextStyle } from 'react-native';

import '../../../i18n';
import { ChoiceField } from '../../../features/ui/choice-field';
import { FormTextField } from '../../../features/ui/form-text-field';
import { OptionChoice } from '../../../features/ui/option-choice';
import { NotSavedNotice, SaveFailure } from '../../../features/ui/save-failure';
import { colors } from '../../../features/ui/theme';
import { repositoryErrorKeys } from '../../../services/data-access/repository-error-message';
import { AA_CONTROL, AA_TEXT, contrast } from '../../../test-support/contrast';

type Element = ReturnType<typeof screen.getByText>;

function styleOf(element: Element): TextStyle {
  return StyleSheet.flatten(element.props.style as TextStyle) ?? {};
}

/** Text on its control: readable, on a border that shows, in a box that can grow. */
function expectReadable(control: Element, text: Element) {
  const box = styleOf(control);
  expect(contrast(styleOf(text).color, box.backgroundColor)).toBeGreaterThanOrEqual(AA_TEXT);
  expect(contrast(box.borderColor, colors.background)).toBeGreaterThanOrEqual(AA_CONTROL);
  expect(box.minHeight).toBeGreaterThanOrEqual(48);
  for (const style of [box, styleOf(text)]) {
    expect(style).not.toHaveProperty('height');
    expect(style).not.toHaveProperty('maxHeight');
  }
  expect(text.props.numberOfLines).toBeUndefined();
  expect(text.props.allowFontScaling).not.toBe(false);
}

const STATES = [
  { name: 'at rest', issue: null, disabled: false },
  { name: 'refused', issue: 'Bitte prüfen.', disabled: false },
  { name: 'locked', issue: null, disabled: true },
] as const;

describe.each(STATES)('$name', ({ issue, disabled }) => {
  it.each([false, true])('a text field (multiline: %s)', async (multiline) => {
    await render(
      <FormTextField
        label="Titel"
        value="Rechnung"
        onChange={jest.fn()}
        issue={issue}
        disabled={disabled}
        multiline={multiline}
      />,
    );
    const field = screen.getByLabelText('Titel');
    expectReadable(field, field);
  });

  it('an option, chosen or not', async () => {
    const options = [
      { value: 'a', name: 'Rechnung' },
      { value: 'b', name: 'Vertrag' },
    ];
    await render(
      <OptionChoice
        label="Art"
        options={options}
        chosen="a"
        onChoose={jest.fn()}
        issue={issue}
        disabled={disabled}
      />,
    );
    const chosen = screen.getByRole('radio', { name: 'Rechnung' });
    const other = screen.getByRole('radio', { name: 'Vertrag' });
    expectReadable(chosen, screen.getByText('Rechnung'));
    expectReadable(other, screen.getByText('Vertrag'));
    // The choice shows without its colour, too.
    expect(styleOf(screen.getByText('Rechnung')).fontWeight).not.toBe(
      styleOf(screen.getByText('Vertrag')).fontWeight,
    );
    expect(styleOf(chosen).borderWidth).toBeGreaterThan(Number(styleOf(other).borderWidth));
  });

  it('a choice field', async () => {
    await render(
      <ChoiceField
        label="Raum"
        none="Kein Raum"
        groups={[]}
        chosen={null}
        onChoose={jest.fn()}
        issue={issue}
        disabled={disabled}
      />,
    );
    const field = screen.getByRole('button', { name: 'Raum: Kein Raum' });
    expectReadable(field, screen.getByText('Kein Raum'));
    if (!disabled) expectReadable(field, screen.getByText('Ändern'));
  });
});

it('keeps the entries of an open choice field readable, chosen or not', async () => {
  const groups = [{ title: 'Keller', choices: [{ id: 'room-1', name: 'Bad' }] }];
  await render(
    <ChoiceField
      label="Raum"
      none="Kein Raum"
      groups={groups}
      chosen="room-1"
      onChoose={jest.fn()}
      issue={null}
    />,
  );
  await fireEvent.press(screen.getByRole('button', { name: 'Raum: Bad, Keller' }));

  expectReadable(screen.getByRole('radio', { name: 'Bad, Keller' }), screen.getByText('Bad'));
  expectReadable(screen.getByRole('radio', { name: 'Kein Raum' }), screen.getByText('Kein Raum'));
  const heading = styleOf(screen.getByRole('header', { name: 'Keller' }));
  expect(contrast(heading.color, colors.background)).toBeGreaterThanOrEqual(AA_TEXT);
});

it('keeps a failed save readable on its own surface, also on the black photo screens', async () => {
  await render(
    <SaveFailure
      keys={repositoryErrorKeys(new DatabaseError({ code: 'rollback-failed' }))}
      texts={{ title: 'Nicht gespeichert', message: 'Bitte erneut versuchen.' }}
      onRetry={jest.fn()}
      onReload={jest.fn()}
    />,
  );
  const box = styleOf(screen.getByText('Nicht gespeichert').parent as Element);
  for (const text of ['Nicht gespeichert', 'Bitte erneut versuchen.']) {
    const { color } = styleOf(screen.getByText(text));
    expect(contrast(color, box.backgroundColor)).toBeGreaterThanOrEqual(AA_TEXT);
  }
});

it('keeps the notice that nothing was saved readable on the page', async () => {
  await render(<NotSavedNotice text="Nicht gespeichert." />);
  const { color } = styleOf(screen.getByText('Nicht gespeichert.'));
  expect(contrast(color, colors.background)).toBeGreaterThanOrEqual(AA_TEXT);
});
