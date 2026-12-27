/**
 * Owns the microphone for the Captions page: one stream at most, and stop() ends it even while the
 * browser's permission prompt is still open.
 */
export interface MicTracks {
  getTracks(): { stop(): void }[];
}

export class MicSession {
  /** Changes on every stop; work started under an older number is thrown away. */
  private generation = 0;
  private opening = false;
  private close: (() => void) | null = null;

  current(): number {
    return this.generation;
  }

  /** false when a stream is already open or asked for, or stop() was called while waiting. */
  async start<S extends MicTracks>(
    open: () => Promise<S>,
    attach: (stream: S) => () => void,
  ): Promise<boolean> {
    if (this.opening || this.close) return false;
    this.opening = true;
    const generation = this.generation;
    const release = (stream: S) => {
      for (const track of stream.getTracks()) track.stop();
    };
    try {
      const stream = await open();
      if (generation !== this.generation) {
        release(stream);
        return false;
      }
      try {
        const detach = attach(stream);
        this.close = () => {
          release(stream);
          detach();
        };
      } catch (err) {
        release(stream);
        throw err;
      }
      return true;
    } catch (err) {
      // A prompt answered "no" after Stop is not an error anyone needs to see.
      if (generation !== this.generation) return false;
      throw err;
    } finally {
      if (generation === this.generation) this.opening = false;
    }
  }

  stop(): void {
    this.generation++;
    this.opening = false;
    this.close?.();
    this.close = null;
  }
}
