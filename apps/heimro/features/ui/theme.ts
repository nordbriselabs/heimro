/**
 * The look of the app in one place (#634): colours, font sizes, spacing and corners. Each value is
 * named after its task, never after its shade, so a dark mode can later swap the values alone.
 * `__tests__/features/ui/theme.test.ts` lists which text may stand on which surface and checks the
 * contrast of every pair. The font stays the system's.
 */

/** The minimum touch target: Android's 48 dp, which also covers Apple's 44 pt. */
export const MIN_TOUCH_TARGET = 48;

/** Colours by task, all as `#RRGGBB`. */
export const colors = {
  /** Titles, names and typed text. */
  text: '#0F1112',
  /** Details, hints and headings of a group; not on `surfacePressed`, where it misses 4.5:1. */
  textSecondary: '#686E72',
  /** Why something was refused, and the label of a deleting button. */
  textDanger: '#B3261E',
  /** On the three `primary` surfaces. */
  textOnPrimary: '#FFFFFF',

  /** The page. */
  background: '#FFFFFF',
  /** What stands out from the page: a secondary button, a chosen entry, a locked field. */
  surface: '#F1F2F3',
  surfacePressed: '#E1E3E5',
  /** Behind the message of a failure. */
  surfaceDanger: '#FDECEA',

  /** The main action of a screen. */
  primary: '#0F1112',
  primaryPressed: '#33383B',
  primaryDisabled: '#686E72',

  /** Around a control to type or choose in: 3:1 against the page (WCAG 1.4.11). */
  controlBorder: '#686E72',
  controlBorderSelected: '#0F1112',
  controlBorderInvalid: '#B3261E',
} as const;

/** Font sizes in points; the system scales them with the user's setting. */
export const fontSize = {
  /** The name of a page. */
  title: 34,
  /** The heading of a section. */
  section: 20,
  /** An entry of a list, a button, typed text. */
  entry: 17,
  /** What stands below or beside an entry, and the label of a field. */
  detail: 15,
  /** The smallest text, such as a line below a picture. */
  caption: 14,
} as const;

/** Distances in points. */
export const spacing = {
  /** Between the content and the edge of the screen. */
  pageEdge: 20,
  /** Between two sections. */
  section: 24,
  /** Between the edge of a control or box and its text. */
  inset: 16,
  /** Between parts that belong together. */
  related: 8,
} as const;

/** Rounded corners in points. */
export const radius = {
  image: 22,
  /** A box around a message. */
  box: 16,
  /**
   * Half the height of a button or field of one line. Fixed, not half of the real height: a label
   * of several lines in a large font would leave the rounder corners.
   */
  control: MIN_TOUCH_TARGET / 2,
} as const;
