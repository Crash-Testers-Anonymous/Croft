import { describe, expect, it } from 'vitest';
import { findWords, formatWords, parseWords, withHeard } from './voice.js';

const words = parseWords('sand\nsandstone\ndirt = dirt, mud\noak_log = oak log, wood');
const heard = (said: string, mode: 'anywhere' | 'word' | 'exact' = 'anywhere', except = '') =>
  findWords(said, { mode, words, exceptions: parseWords(except).flatMap((w) => w.forms) });

describe('findWords, anywhere in what was said', () => {
  it('finds a word spread across others, when its letters are in a row', () => {
    expect(heard('it is and was')).toEqual(['sand']); // iS AND
    expect(heard('That was, and it is!')).toEqual(['sand']); // waS, AND
    expect(heard('a sad end')).toEqual([]);
    expect(heard('SAND')).toEqual(['sand']);
  });

  it('lets the longest word win, so sandstone does not also take the sand', () => {
    expect(heard('sandstone')).toEqual(['sandstone']);
    expect(heard('sandstone and sand')).toEqual(['sandstone', 'sand']);
  });

  it('runs each word once, in the order they were said', () => {
    expect(heard('mud on sand, more dirt and sand')).toEqual(['dirt', 'sand']);
  });

  it('knows other names of a word and passes the first one on', () => {
    expect(heard('I need an oak log')).toEqual(['oak_log']);
    expect(heard('would you')).toEqual([]);
  });

  it('leaves out what an exception covers', () => {
    expect(heard('a thousand', 'anywhere')).toEqual(['sand']);
    expect(heard('a thousand grains of sand', 'anywhere', 'thousand')).toEqual(['sand']);
    expect(heard('a thousand', 'anywhere', 'thousand')).toEqual([]);
  });

  it('reads accents and capitals as plain letters, and takes other scripts', () => {
    const cafe = { mode: 'word' as const, words: parseWords('café\nпесок'), exceptions: [] };
    expect(findWords('one CAFE please', cafe)).toEqual(['café']);
    expect(findWords('Это песок.', cafe)).toEqual(['песок']);
  });
});

describe('the stricter ways', () => {
  it('whole words only', () => {
    expect(heard('it is and was', 'word')).toEqual([]);
    expect(heard('a thousand', 'word')).toEqual([]);
    expect(heard('sand, please: an oak log', 'word')).toEqual(['sand', 'oak_log']);
  });

  it('only when nothing else was said', () => {
    expect(heard('Oak log.', 'exact')).toEqual(['oak_log']);
    expect(heard('an oak log', 'exact')).toEqual([]);
  });
});

it('keeps a word list through the text box, without empty and double ones', () => {
  const text = 'sand\noak_log = oak log, wood';
  expect(formatWords(parseWords(`${text}\n\n = \n sand \n!!!`))).toBe(text);
});

it('fills the word in everywhere in the parameters of a step', () => {
  const params = { command: 'fill {word} {other}', list: ['{said}', 3], deep: { a: '{word}' } };
  expect(withHeard(params, { word: 'sand', said: 'x {word}' })).toEqual({
    command: 'fill sand {other}',
    list: ['x {word}', 3],
    deep: { a: 'sand' },
  });
});
