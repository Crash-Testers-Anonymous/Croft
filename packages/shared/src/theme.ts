/**
 * The look of everything viewers see: overlays, the viewer pages, and what a new wheel or badge
 * starts with. A host sets it on the dashboard's "Your look" page (overlay_settings, row `theme`),
 * so nobody's brand has to be in the code.
 */

export interface Theme {
  /** Frames, headings, the main colour. */
  primary: string;
  /** The second colour, next to the first. */
  secondary: string;
  /** What should jump out: numbers, winners, progress. */
  accent: string;
  /** Behind text. */
  dark: string;
}

export const DEFAULT_THEME: Theme = {
  primary: '#38bdf8',
  secondary: '#6366f1',
  accent: '#fbbf24',
  dark: '#0f172a',
};

/** From stored settings; what is missing or no #rrggbb colour is the default one. */
export function parseTheme(values: Record<string, unknown> | null | undefined): Theme {
  const colour = (name: keyof Theme) => {
    const value = String(values?.[name] ?? '').toLowerCase();
    return /^#[0-9a-f]{6}$/.test(value) ? value : DEFAULT_THEME[name];
  };
  return {
    primary: colour('primary'),
    secondary: colour('secondary'),
    accent: colour('accent'),
    dark: colour('dark'),
  };
}

/** The variables all overlay styles use, for a <style> tag. */
export const themeCss = (theme: Theme) =>
  `:root{${Object.entries(theme)
    .map(([name, value]) => `--croft-${name}:${value}`)
    .join(';')}}`;

/** Cycled for wheel entries without a colour of their own. */
export const wheelColors = (theme: Theme) => [
  theme.primary,
  theme.accent,
  theme.secondary,
  '#f472b6',
  '#34d399',
  '#fb923c',
];
