import { afterEach, describe, expect, it } from 'vitest';
import { constantTimeEqual, requireServiceToken, resolveServiceToken } from './http-auth.js';

function fakeReq(path: string, authHeader?: string) {
  return {
    path,
    header: (name: string) => (name.toLowerCase() === 'authorization' ? authHeader : undefined),
  };
}

function fakeRes() {
  const res = {
    statusCode: 0,
    body: undefined as unknown,
    status(code: number) {
      res.statusCode = code;
      return res;
    },
    json(body: unknown) {
      res.body = body;
      return res;
    },
  };
  return res;
}

describe('constantTimeEqual', () => {
  it('matches equal strings and rejects different ones, including different lengths', () => {
    expect(constantTimeEqual('secret', 'secret')).toBe(true);
    expect(constantTimeEqual('secret', 'wrong')).toBe(false);
    expect(constantTimeEqual('secret', 'secretlonger')).toBe(false);
    expect(constantTimeEqual('', '')).toBe(true);
  });
});

describe('resolveServiceToken', () => {
  const ENV_VAR = 'TEST_SERVICE_TOKEN';
  afterEach(() => {
    delete process.env[ENV_VAR];
  });

  it('returns undefined when unset or empty, the value otherwise', () => {
    expect(resolveServiceToken(ENV_VAR)).toBeUndefined();
    process.env[ENV_VAR] = '';
    expect(resolveServiceToken(ENV_VAR)).toBeUndefined();
    process.env[ENV_VAR] = 'abc123';
    expect(resolveServiceToken(ENV_VAR)).toBe('abc123');
  });
});

describe('requireServiceToken', () => {
  const originalNodeEnv = process.env.NODE_ENV;
  afterEach(() => {
    process.env.NODE_ENV = originalNodeEnv;
  });

  it('throws at construction time when unset in production', () => {
    process.env.NODE_ENV = 'production';
    expect(() => requireServiceToken(undefined, { serviceName: 'test' })).toThrow(/SERVICE_TOKEN/);
  });

  it('allows every request through when unset outside production', () => {
    process.env.NODE_ENV = 'development';
    const middleware = requireServiceToken(undefined, { serviceName: 'test' });
    const res = fakeRes();
    let called = false;
    middleware(fakeReq('/actions'), res as never, () => {
      called = true;
    });
    expect(called).toBe(true);
    expect(res.statusCode).toBe(0);
  });

  it('always allows public paths through regardless of auth', () => {
    const middleware = requireServiceToken('correct-token', { serviceName: 'test' });
    const res = fakeRes();
    let called = false;
    middleware(fakeReq('/health'), res as never, () => {
      called = true;
    });
    expect(called).toBe(true);
  });

  it('rejects a missing or wrong bearer token with 401', () => {
    const middleware = requireServiceToken('correct-token', { serviceName: 'test' });

    const noAuthRes = fakeRes();
    let noAuthNextCalled = false;
    middleware(fakeReq('/actions'), noAuthRes as never, () => {
      noAuthNextCalled = true;
    });
    expect(noAuthNextCalled).toBe(false);
    expect(noAuthRes.statusCode).toBe(401);

    const wrongAuthRes = fakeRes();
    let wrongAuthNextCalled = false;
    middleware(fakeReq('/actions', 'Bearer nope'), wrongAuthRes as never, () => {
      wrongAuthNextCalled = true;
    });
    expect(wrongAuthNextCalled).toBe(false);
    expect(wrongAuthRes.statusCode).toBe(401);
  });

  it('allows a correct bearer token through', () => {
    const middleware = requireServiceToken('correct-token', { serviceName: 'test' });
    const res = fakeRes();
    let called = false;
    middleware(fakeReq('/actions', 'Bearer correct-token'), res as never, () => {
      called = true;
    });
    expect(called).toBe(true);
    expect(res.statusCode).toBe(0);
  });

  it('treats a publicPaths entry ending in "/" as a prefix, everything else as exact', () => {
    const middleware = requireServiceToken('correct-token', {
      serviceName: 'test',
      publicPaths: ['/health', '/audio/'],
    });

    const audioRes = fakeRes();
    let audioCalled = false;
    middleware(fakeReq('/audio/some-file.mp3'), audioRes as never, () => {
      audioCalled = true;
    });
    expect(audioCalled).toBe(true);

    // '/audioz' must not match the '/audio/' prefix.
    const notAudioRes = fakeRes();
    let notAudioCalled = false;
    middleware(fakeReq('/audioz'), notAudioRes as never, () => {
      notAudioCalled = true;
    });
    expect(notAudioCalled).toBe(false);
    expect(notAudioRes.statusCode).toBe(401);
  });
});
