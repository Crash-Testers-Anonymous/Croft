/**
 * The look of everything Croft shows: overlays, the viewer pages, and the colours new wheels, lights
 * and badges start with. A host sets their own with THEME_* (docs/features/theme.md), so nobody's
 * brand has to be in the code.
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

type Env = Record<string, string | undefined>;

/** A colour that is empty or not #rrggbb falls back to the default one. */
export function readTheme(env: Env): Theme {
  const colour = (name: keyof Theme) => {
    const value = env[`THEME_${name.toUpperCase()}`]?.trim().toLowerCase() ?? '';
    return /^#[0-9a-f]{6}$/.test(value) ? value : DEFAULT_THEME[name];
  };
  return {
    primary: colour('primary'),
    secondary: colour('secondary'),
    accent: colour('accent'),
    dark: colour('dark'),
  };
}

// Also imported by browser code, which has no process.
export const THEME = readTheme((globalThis as { process?: { env?: Env } }).process?.env ?? {});

/** The variables all overlay styles use, for a <style> tag. */
export const themeCss = (theme: Theme = THEME) =>
  `:root{${Object.entries(theme)
    .map(([name, value]) => `--croft-${name}:${value}`)
    .join(';')}}`;
