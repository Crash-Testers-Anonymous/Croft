import { describe, expect, it } from 'vitest';
import {
  describeResult,
  parseTitleForm,
  parseYoutubeSettings,
  verticalPossible,
} from './stream-page';

function form(values: Record<string, string>) {
  const data = new FormData();
  for (const [k, v] of Object.entries(values)) data.set(k, v);
  return data;
}

describe('parseTitleForm', () => {
  it('passes on the picked broadcast', () => {
    const values = { title: 'Hi', youtube: '1', broadcastId: 'abc' };
    expect(parseTitleForm(form(values))).toMatchObject({ broadcastId: 'abc' });
  });

  it('sends only the title when no YouTube choices were shown', () => {
    expect(parseTitleForm(form({ title: ' Hi ' }))).toEqual({ title: 'Hi' });
  });

  it('reads the YouTube choices and refuses a start time in the past', () => {
    const values = { title: 'Hi', youtube: '1', createIfNone: 'on', privacy: 'unlisted' };
    expect(parseTitleForm(form(values))).toEqual({
      title: 'Hi',
      createIfNone: true,
      createVertical: false,
      privacy: 'unlisted',
    });
    expect(() => parseTitleForm(form({ ...values, startAt: '2020-01-01T00:00:00Z' }))).toThrow(
      /future/,
    );
    expect(() => parseTitleForm(form({ title: ' ' }))).toThrow(/required/);
  });
});

it('sends a Twitch game only when one was typed', () => {
  expect(parseTitleForm(form({ title: 'Hi', game: ' Tetris ' }))).toEqual({
    title: 'Hi',
    game: 'Tetris',
  });
  expect(parseTitleForm(form({ title: 'Hi', game: ' ' }))).toEqual({ title: 'Hi' });
});

it('sends a vertical title only when one was typed', () => {
  const values = { title: 'Hi', youtube: '1', verticalTitle: ' Tall ' };
  expect(parseTitleForm(form(values)).verticalTitle).toBe('Tall');
  expect(parseTitleForm(form({ ...values, verticalTitle: ' ' }))).not.toHaveProperty(
    'verticalTitle',
  );
});

it('keeps the spaces of the prefix and suffix, which may be empty', () => {
  const saved = parseYoutubeSettings(form({ verticalPrefix: '', verticalSuffix: ' #tall ' }));
  expect(saved).toMatchObject({ youtubeVerticalPrefix: '', youtubeVerticalSuffix: ' #tall ' });
  const long = parseYoutubeSettings(form({ verticalPrefix: `<${'a'.repeat(60)}` }));
  expect(long.youtubeVerticalPrefix).toBe('a'.repeat(40));
  // A form without the field leaves the default.
  expect(parseYoutubeSettings(form({}))).not.toHaveProperty('youtubeVerticalSuffix');
});

it('offers a vertical title as soon as there may be a vertical broadcast', () => {
  expect(verticalPossible({})).toBe(false);
  expect(verticalPossible({ youtubeCroftBroadcasts: [{ id: 'a', vertical: false }] })).toBe(false);
  // Ticked, but no stream key saved yet.
  expect(verticalPossible({ youtubeCreateVertical: true })).toBe(true);
  expect(verticalPossible({ youtubeVerticalStreamId: 's' })).toBe(true);
  expect(verticalPossible({ youtubeShortsBroadcastId: 'b' })).toBe(true);
  expect(verticalPossible({ youtubeCroftBroadcasts: [{ id: 'a', vertical: true }] })).toBe(true);
});

it('keeps only known privacy values', () => {
  expect(parseYoutubeSettings(form({ privacy: 'everyone' })).youtubePrivacy).toBe('public');
});

describe('describeResult', () => {
  const row = { status: 'pending', detail: null, createdAt: new Date(0) };

  it('says when a service never answered, and never hides a missing platform', () => {
    expect(describeResult(row, 1000).label).toBe('sending…');
    expect(describeResult(row, 60_000).label).toBe('no answer');
    expect(describeResult(undefined).label).toBe('not connected');
  });
});
