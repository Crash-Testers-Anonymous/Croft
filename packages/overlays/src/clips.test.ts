import { describe, expect, it } from 'vitest';
import { clipFileUrl, isValidOrientation } from './clips.js';

describe('isValidOrientation', () => {
  it('accepts horizontal and vertical', () => {
    expect(isValidOrientation('horizontal')).toBe(true);
    expect(isValidOrientation('vertical')).toBe(true);
  });

  it('rejects anything else, including case variants and empty string', () => {
    expect(isValidOrientation('Horizontal')).toBe(false);
    expect(isValidOrientation('square')).toBe(false);
    expect(isValidOrientation('')).toBe(false);
    expect(isValidOrientation(undefined)).toBe(false);
    expect(isValidOrientation(null)).toBe(false);
  });
});

describe('clipFileUrl', () => {
  it('builds a URL under the static clip-file route, URL-encoding the filename', () => {
    expect(clipFileUrl('abc-123.mp4')).toBe('/overlays/clips/files/abc-123.mp4');
  });

  it('encodes characters that would otherwise break the path segment', () => {
    expect(clipFileUrl('a b.mp4')).toBe('/overlays/clips/files/a%20b.mp4');
  });
});
