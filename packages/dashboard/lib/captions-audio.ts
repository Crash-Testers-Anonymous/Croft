/**
 * Browser side of live captions: cut the microphone stream into utterances and encode each as a
 * small 16 kHz mono WAV, which every Whisper server takes. No browser speech API is involved.
 */
export interface SegmenterOptions {
  /** RMS level above which a block counts as speech. */
  threshold: number;
  silenceMs: number;
  maxMs: number;
  /** Shorter bursts (clicks, coughs) are dropped. */
  minSpeechMs: number;
  preRollMs: number;
}

export const SEGMENTER_DEFAULTS: SegmenterOptions = {
  threshold: 0.015,
  silenceMs: 700,
  maxMs: 8000,
  minSpeechMs: 250,
  preRollMs: 250,
};

export function rms(block: Float32Array): number {
  let sum = 0;
  for (const v of block) sum += v * v;
  return block.length ? Math.sqrt(sum / block.length) : 0;
}

function join(blocks: Float32Array[]): Float32Array {
  const out = new Float32Array(blocks.reduce((n, b) => n + b.length, 0));
  let at = 0;
  for (const block of blocks) {
    out.set(block, at);
    at += block.length;
  }
  return out;
}

export class UtteranceSegmenter {
  private preRoll: Float32Array[] = [];
  private blocks: Float32Array[] = [];
  private speechMs = 0;
  private silenceMs = 0;
  private totalMs = 0;

  constructor(
    private readonly sampleRate: number,
    public readonly options: SegmenterOptions = { ...SEGMENTER_DEFAULTS },
  ) {}

  /** Feed one block of samples; returns an utterance when one has just ended. */
  push(input: Float32Array): Float32Array | null {
    const block = input.slice(); // the audio engine reuses its buffer
    const ms = (block.length / this.sampleRate) * 1000;
    const loud = rms(block) >= this.options.threshold;

    if (this.blocks.length === 0) {
      if (!loud) {
        this.preRoll.push(block);
        const keep = Math.ceil(this.options.preRollMs / ms);
        while (this.preRoll.length > keep) this.preRoll.shift();
        return null;
      }
      this.blocks = this.preRoll;
      this.preRoll = [];
    }

    this.blocks.push(block);
    this.totalMs += ms;
    if (loud) {
      this.speechMs += ms;
      this.silenceMs = 0;
    } else {
      this.silenceMs += ms;
    }
    if (this.silenceMs < this.options.silenceMs && this.totalMs < this.options.maxMs) return null;
    return this.flush();
  }

  /** Ends the current utterance (also used when the microphone is switched off). */
  flush(): Float32Array | null {
    const enough = this.speechMs >= this.options.minSpeechMs;
    const out = enough ? join(this.blocks) : null;
    this.blocks = [];
    this.preRoll = [];
    this.speechMs = 0;
    this.silenceMs = 0;
    this.totalMs = 0;
    return out;
  }
}

export const WAV_RATE = 16_000;

export function encodeWav(samples: Float32Array, inputRate: number): ArrayBuffer {
  const ratio = Math.max(1, inputRate / WAV_RATE);
  const rate = inputRate > WAV_RATE ? WAV_RATE : inputRate;
  const length = Math.floor(samples.length / ratio);
  const buffer = new ArrayBuffer(44 + length * 2);
  const view = new DataView(buffer);
  const text = (at: number, value: string) => {
    for (let i = 0; i < value.length; i++) view.setUint8(at + i, value.charCodeAt(i));
  };
  text(0, 'RIFF');
  view.setUint32(4, 36 + length * 2, true);
  text(8, 'WAVE');
  text(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, rate, true);
  view.setUint32(28, rate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  text(36, 'data');
  view.setUint32(40, length * 2, true);
  for (let i = 0; i < length; i++) {
    // Averaging the source samples is enough of a low-pass for speech recognition.
    const from = Math.floor(i * ratio);
    const to = Math.max(from + 1, Math.floor((i + 1) * ratio));
    let sum = 0;
    for (let j = from; j < to; j++) sum += samples[j] ?? 0;
    const v = Math.max(-1, Math.min(1, sum / (to - from)));
    view.setInt16(44 + i * 2, v < 0 ? v * 0x8000 : v * 0x7fff, true);
  }
  return buffer;
}
