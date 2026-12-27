import { describe, expect, it } from 'vitest';
import { encodeWav, UtteranceSegmenter } from './captions-audio';

const RATE = 16_000;
const block = (amplitude: number) => new Float32Array(1600).fill(amplitude); // 100 ms
const feed = (s: UtteranceSegmenter, amplitude: number, blocks: number) => {
  const out: Float32Array[] = [];
  for (let i = 0; i < blocks; i++) {
    const u = s.push(block(amplitude));
    if (u) out.push(u);
  }
  return out;
};

describe('UtteranceSegmenter', () => {
  it('ends an utterance after a pause, keeping a little lead-in', () => {
    const s = new UtteranceSegmenter(RATE);
    expect(feed(s, 0, 20)).toHaveLength(0);
    expect(feed(s, 0.2, 10)).toHaveLength(0);
    const [utterance] = feed(s, 0, 10);
    // 3 lead-in + 10 spoken + 7 trailing blocks
    expect(utterance?.length).toBe(20 * 1600);
  });

  it('cuts long speech at the maximum and drops clicks', () => {
    const s = new UtteranceSegmenter(RATE);
    expect(feed(s, 0.2, 85)).toHaveLength(1);
    s.flush();
    feed(s, 0.2, 1);
    expect(feed(s, 0, 10)).toHaveLength(0);
  });
});

describe('encodeWav', () => {
  it('writes a 16 kHz mono WAV', () => {
    const view = new DataView(encodeWav(new Float32Array(48_000).fill(1), 48_000));
    expect(view.byteLength).toBe(44 + 16_000 * 2);
    expect(view.getUint32(24, true)).toBe(16_000);
    expect(view.getInt16(44, true)).toBe(32767);
  });
});
