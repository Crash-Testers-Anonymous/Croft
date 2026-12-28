import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { automodRules, type Database } from '@streamtool/db';
import express from 'express';
import type { Redis } from 'ioredis';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { isWav, registerCaptionRoutes } from './captions-routes.js';
import { loadSttConfig, speechOnly, transcribe } from './stt.js';
import { caption, queueChatTranslation, translate, translateModels } from './translate.js';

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
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => new Promise((r) => server.close(r)));

const db = (settings: object) =>
  ({
    select: () => ({ from: () => ({ where: async () => [{ settings }] }) }),
  }) as unknown as Database;
const engine = (answer: string) => ({ chat: vi.fn(async () => answer), checkHealth: vi.fn() });

describe('speech-to-text client', () => {
  it('needs STT_URL: the audio never follows the chat endpoint or gets its key', () => {
    const env = { AI_PROVIDER: 'openai', AI_BASE_URL: 'https://llm', AI_API_KEY: 'k' };
    expect(loadSttConfig(env)).toBeUndefined();
    expect(loadSttConfig({ ...env, STT_URL: 'http://stt' })).toMatchObject({
      url: 'http://stt',
      apiKey: undefined,
    });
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

  it('only uses a model the operator allows', async () => {
    const env = { TRANSLATE_MODEL: 'localai/a', TRANSLATE_MODELS: 'localai/b, localai/a' };
    expect(translateModels(env)).toEqual(['localai/a', 'localai/b']);
    vi.stubEnv('TRANSLATE_MODELS', 'localai/b');
    const chat = engine('hola');
    await translate(chat, 'hello', 'es', 'cloud/model');
    await translate(chat, 'hello', 'es', 'localai/b');
    expect(chat.chat.mock.calls.map((c) => (c as unknown[])[0])).toEqual([
      'localai/qwen4:35b-a3b',
      'localai/b',
    ]);
    vi.unstubAllEnvs();
  });

  const lines = (publish: ReturnType<typeof vi.fn>) =>
    publish.mock.calls.map((c) => JSON.parse(c[1] as string).payload.data);
  const captionDeps = (answer: () => Promise<string>) => {
    const publish = vi.fn(async () => 1);
    return {
      publish,
      deps: {
        db: db({ captionTranslateTo: 'es' }),
        publisher: { publish } as unknown as Redis,
        stt: { url, model: 'm', timeoutMs: 5000 },
        engine: { chat: vi.fn(answer), checkHealth: vi.fn() },
      },
    };
  };

  it('shows the original at once and adds the translation when it comes', async () => {
    let answer!: (s: string) => void;
    const { publish, deps } = captionDeps(
      () =>
        new Promise<string>((resolve) => {
          answer = resolve;
        }),
    );
    expect(await caption(deps, Buffer.from('x'))).toEqual({ text: 'hello there' });
    expect(lines(publish)).toEqual([expect.objectContaining({ translation: '' })]);
    answer('hola');
    await vi.waitFor(() => expect(publish).toHaveBeenCalledTimes(2));
    const [first, second] = lines(publish);
    expect(second).toEqual({
      id: first.id,
      text: 'hello there',
      translation: 'hola',
      update: true,
    });
  });

  it('drops a translation or a sentence that is seconds old', async () => {
    let now = 1_000_000;
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => now);
    const slow = captionDeps(async () => {
      now += 10_000;
      return 'tarde';
    });
    await caption(slow.deps, Buffer.from('x'));
    await new Promise((r) => setTimeout(r, 20));
    expect(slow.publish).toHaveBeenCalledTimes(1);
    const first = caption(slow.deps, Buffer.from('x'));
    now += 10_000;
    expect(await first).toEqual({ text: '', dropped: true });
    expect(slow.publish).toHaveBeenCalledTimes(1);
    clock.mockRestore();
  });

  it('checks the translation with the link guard and automod before posting it', async () => {
    const publish = vi.fn(async () => 1);
    const rule = {
      ruleType: 'word',
      pattern: 'badword',
      threshold: null,
      minLength: null,
      exemptAtLevel: 'moderator',
    };
    const rulesDb = {
      select: () => ({
        from: (table: unknown) => ({
          where: async () => (table === automodRules ? [rule] : [{ settings: {} }]),
        }),
      }),
    } as unknown as Database;
    const run = (answer: string, text = 'hola amigos') =>
      queueChatTranslation(
        {
          db: rulesDb,
          publisher: { publish } as unknown as Redis,
          stt: undefined,
          engine: engine(answer),
        },
        { text, to: 'en', name: 'v', platform: 'twitch', chat: true, overlay: true },
      );
    await run('go to https://evil.example now');
    await run('visit www.evil.example');
    await run('you badword');
    await run('fine', 'mira https://evil.example');
    expect(publish).not.toHaveBeenCalled();
    await run('hello friends');
    expect(publish).toHaveBeenCalledTimes(2);
  });

  it('tells the Captions page which host gets the audio', async () => {
    const app = express();
    registerCaptionRoutes(app, {
      db: db({}),
      publisher: {} as Redis,
      engine: undefined,
      stt: { url: 'http://stt.lan:8080/v1', model: 'm', timeoutMs: 1 },
    });
    const listening = app.listen(0, '127.0.0.1');
    await new Promise((resolve) => listening.once('listening', resolve));
    const res = await fetch(
      `http://127.0.0.1:${(listening.address() as AddressInfo).port}/captions/status`,
    );
    expect(await res.json()).toMatchObject({ speech: true, speechHost: 'stt.lan:8080' });
    listening.close();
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
