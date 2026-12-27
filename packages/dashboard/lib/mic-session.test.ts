import { describe, expect, it, vi } from 'vitest';
import { MicSession } from './mic-session.js';

function fakeStream() {
  const stop = vi.fn();
  return { stop, getTracks: () => [{ stop }] };
}
function prompt() {
  let allow!: (s: ReturnType<typeof fakeStream>) => void;
  const open = vi.fn(
    () =>
      new Promise<ReturnType<typeof fakeStream>>((resolve) => {
        allow = resolve;
      }),
  );
  return { open, allow: (s: ReturnType<typeof fakeStream>) => allow(s) };
}

describe('MicSession', () => {
  it('asks only once while the permission prompt is open, and stop ends the stream', async () => {
    const mic = new MicSession();
    const p = prompt();
    const stream = fakeStream();
    const detach = vi.fn();
    const first = mic.start(p.open, () => detach);
    expect(await mic.start(p.open, () => detach)).toBe(false);
    expect(p.open).toHaveBeenCalledTimes(1);
    p.allow(stream);
    expect(await first).toBe(true);
    expect(await mic.start(p.open, () => detach)).toBe(false);
    mic.stop();
    expect(stream.stop).toHaveBeenCalled();
    expect(detach).toHaveBeenCalled();
  });

  it('stops a stream that arrives after Stop or after leaving the page', async () => {
    const mic = new MicSession();
    const late = prompt();
    const attach = vi.fn(() => () => {});
    const first = mic.start(late.open, attach);
    mic.stop();
    const again = prompt();
    const second = mic.start(again.open, attach);
    const stale = fakeStream();
    late.allow(stale);
    expect(await first).toBe(false);
    expect(stale.stop).toHaveBeenCalled();
    expect(attach).not.toHaveBeenCalled();
    again.allow(fakeStream());
    expect(await second).toBe(true);
  });

  it('releases the microphone when setting up the audio fails', async () => {
    const mic = new MicSession();
    const stream = fakeStream();
    await expect(
      mic.start(
        async () => stream,
        () => {
          throw new Error('no AudioContext');
        },
      ),
    ).rejects.toThrow('no AudioContext');
    expect(stream.stop).toHaveBeenCalled();
    expect(
      await mic.start(
        async () => fakeStream(),
        () => () => {},
      ),
    ).toBe(true);
  });
});
