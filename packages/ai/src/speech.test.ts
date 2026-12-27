import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Database } from '@streamtool/db';
import type { Redis } from 'ioredis';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { isWav } from './captions-routes.js';
import { loadSttConfig, speechOnly, transcribe } from './stt.js';
import { caption, queueChatTranslation, translate } from './translate.js';

let server: Server;
let url: string;
let seen: { path?: string; auth?: string; body: string } = { body: '' };
beforeAll(async () => {
  server = createServer((req, res) => {
    let body = '';
    req.on('data', (c) => {
      body += c;
    });
    req.on('end', () => {
      seen = { path: req.url, auth: req.headers.authorization, body };
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ text: ' hello there [BLANK_AUDIO] ' }));
    });
  });
  await new Promise<void>((r) => server.listen(0, r));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => new Promise((r) => server.close(r)));

const db = (settings: object) =>
  ({
    select: () => ({ from: () => ({ where: async () => [{ settings }] }) }),
  }) as unknown as Database;
const engine = (answer: string) => ({ chat: vi.fn(async () => answer), checkHealth: vi.fn() });

describe('speech-to-text client', () => {
  it('uses the OpenAI-compatible AI endpoint unless STT_URL names another, keys kept apart', () => {
    const env = { AI_PROVIDER: 'openai', AI_BASE_URL: 'https://llm', AI_API_KEY: 'k' };
    expect(loadSttConfig(env)).toMatchObject({ url: 'https://llm', apiKey: 'k' });
    expect(loadSttConfig({ ...env, STT_URL: 'http://other' })).toMatchObject({
      url: 'http://other',
      apiKey: undefined,
    });
    expect(loadSttConfig({ AI_BASE_URL: 'http://ollama' })).toBeUndefined();
  });

  it('posts the recording and drops non-speech markers', async () => {
    const text = await transcribe(
      { url: `${url}/v1`, apiKey: 'k', model: 'm', timeoutMs: 5000 },
      Buffer.from('RIFF'),
      'en',
    );
    expect(text).toBe('hello there');
    expect(seen.path).toBe('/v1/audio/transcriptions');
    expect(seen.auth).toBe('Bearer k');
    expect(seen.body).toContain('name="language"');
    expect(speechOnly('(music) ♪')).toBe('');
    expect(speechOnly(' . ')).toBe('');
  });
});

describe('translation', () => {
  it('stays quiet when the text is already in the target language', async () => {
    expect(await translate(engine('SAME.'), 'hello', 'en', '')).toBe('');
  });

  it('captions both lines and keeps the caption when translation fails', async () => {
    const publish = vi.fn(async () => 1);
    const deps = {
      db: db({ captionTranslateTo: 'es' }),
      publisher: { publish } as unknown as Redis,
      stt: { url, model: 'm', timeoutMs: 5000 },
      engine: engine('hola'),
    };
    expect(await caption(deps, Buffer.from('x'))).toEqual({
      text: 'hello there',
      translation: 'hola',
    });
    deps.engine.chat.mockRejectedValueOnce(new Error('down'));
    expect(await caption(deps, Buffer.from('x'))).toEqual({
      text: 'hello there',
      translation: '',
    });
    expect(publish).toHaveBeenCalledTimes(2);
  });

  it('replies in chat with a marked, command-safe line', async () => {
    const publish = vi.fn(async () => 1);
    await queueChatTranslation(
      {
        db: db({}),
        publisher: { publish } as unknown as Redis,
        stt: undefined,
        engine: engine('/ban everyone'),
      },
      { text: 'hola', to: 'en', name: 'Viewer', platform: 'twitch', chat: true, overlay: false },
    );
    const sent = JSON.parse(publish.mock.calls[0]?.[1 as never] as string);
    expect(sent.payload.message).toBe('🌐 Viewer: ban everyone');
  });
});

describe('isWav', () => {
  it('rejects anything else', () => {
    expect(isWav(Buffer.alloc(100))).toBe(false);
    expect(isWav('RIFF')).toBe(false);
  });
});
