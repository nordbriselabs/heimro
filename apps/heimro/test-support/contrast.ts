/** The contrast of two colours as WCAG 2 defines it, for the tests of `features/ui/`. */

/** What WCAG AA asks of text of a normal size. */
export const AA_TEXT = 4.5;
/** What WCAG 1.4.11 asks of the shape or border of a control. */
export const AA_CONTROL = 3;

/** WCAG relative luminance of a `#RRGGBB` colour. */
function luminance(hex: string): number {
  if (!/^#[0-9a-f]{6}$/i.test(hex)) throw new Error(`test: not a #RRGGBB colour: ${hex}`);
  const channels = [1, 3, 5].map((start) => {
    const value = Number.parseInt(hex.slice(start, start + 2), 16) / 255;
    return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  });
  const [red = 0, green = 0, blue = 0] = channels;
  return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
}

/** WCAG contrast ratio of two `#RRGGBB` colours; throws for any other colour, also a missing one. */
export function contrast(first: unknown, second: unknown): number {
  const [darker = 0, lighter = 0] = [luminance(String(first)), luminance(String(second))].sort(
    (a, b) => a - b,
  );
  return (lighter + 0.05) / (darker + 0.05);
}
