/**
 * piper-tts, the default local engine — no API key, runs entirely in the
 * container via child_process. Model files are baked into the image (see
 * packages/tts/Dockerfile); PIPER_MODEL is the default voice's .onnx path,
 * PIPER_VOICES_DIR is where per-request voiceId overrides are resolved from.
 */
import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SynthesizeResult, TtsEngine } from './types.js';

const PIPER_BIN = process.env.PIPER_BIN ?? 'piper';
const DEFAULT_MODEL = process.env.PIPER_MODEL ?? '/opt/piper/voices/en_US-lessac-medium.onnx';
const VOICES_DIR = process.env.PIPER_VOICES_DIR ?? '/opt/piper/voices';

function resolveModelPath(voiceId: string | undefined): string {
  if (!voiceId) return DEFAULT_MODEL;
  // voiceId is a piper voice name (e.g. "en_US-lessac-medium"), never a path —
  // resolving it under a fixed directory keeps a malicious voiceId from
  // reading arbitrary files off the container's filesystem.
  const safeName = voiceId.replace(/[^a-zA-Z0-9_-]/g, '');
  return join(VOICES_DIR, `${safeName}.onnx`);
}

export function createPiperEngine(): TtsEngine {
  return {
    async synthesize(text: string, voiceId: string | undefined): Promise<SynthesizeResult> {
      const model = resolveModelPath(voiceId);
      const dir = await mkdtemp(join(tmpdir(), 'piper-'));
      const outFile = join(dir, 'out.wav');
      try {
        await new Promise<void>((resolve, reject) => {
          const proc = spawn(PIPER_BIN, ['--model', model, '--output_file', outFile]);
          let stderr = '';
          proc.stderr.on('data', (chunk) => {
            stderr += chunk.toString();
          });
          proc.on('error', (err) => reject(new Error(`failed to spawn piper: ${err.message}`)));
          proc.on('close', (code) => {
            if (code === 0) resolve();
            else reject(new Error(`piper exited with code ${code}: ${stderr.trim()}`));
          });
          proc.stdin.write(text);
          proc.stdin.end();
        });
        const audio = await readFile(outFile);
        return { audio, contentType: 'audio/wav' };
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    },
  };
}
