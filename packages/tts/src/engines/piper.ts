/**
 * piper-tts, the default local engine — no API key, runs entirely in the
 * container via child_process. Model files are baked into the image (see
 * packages/tts/Dockerfile); PIPER_MODEL is the default voice's .onnx path,
 * PIPER_VOICES_DIR is where per-request voiceId overrides are resolved from.
 */
import { spawn } from 'node:child_process';
import { access, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SynthesizeResult, TtsEngine } from './types.js';

const PIPER_BIN = process.env.PIPER_BIN ?? 'piper';
const DEFAULT_MODEL = process.env.PIPER_MODEL ?? '/opt/piper/voices/en_US-lessac-medium.onnx';
const VOICES_DIR = process.env.PIPER_VOICES_DIR ?? '/opt/piper/voices';
/** Piper synthesizes fast, but this covers a slow container under load without hanging the queue forever. */
const SYNTHESIZE_TIMEOUT_MS = 30_000;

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
      try {
        await access(model);
      } catch {
        throw new Error(`piper voice model not found: ${model}`);
      }

      const dir = await mkdtemp(join(tmpdir(), 'piper-'));
      const outFile = join(dir, 'out.wav');
      try {
        await new Promise<void>((resolve, reject) => {
          const proc = spawn(PIPER_BIN, ['--model', model, '--output_file', outFile], {
            timeout: SYNTHESIZE_TIMEOUT_MS,
            killSignal: 'SIGKILL',
          });
          let stderr = '';
          let settled = false;
          const finish = (err?: Error) => {
            if (settled) return;
            settled = true;
            err ? reject(err) : resolve();
          };

          proc.stderr.on('data', (chunk) => {
            stderr += chunk.toString();
          });
          // Without this, piper exiting early (e.g. right after the model-file
          // check races a mid-boot container) turns a write to its closed
          // stdin into an unhandled 'error' event that crashes the process.
          proc.stdin.on('error', () => {});
          proc.on('error', (err) => finish(new Error(`failed to spawn piper: ${err.message}`)));
          proc.on('close', (code, signal) => {
            if (signal === 'SIGKILL') {
              finish(new Error(`piper timed out after ${SYNTHESIZE_TIMEOUT_MS}ms and was killed`));
            } else if (code === 0) {
              finish();
            } else {
              finish(new Error(`piper exited with code ${code}: ${stderr.trim()}`));
            }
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
