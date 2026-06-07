/**
 * Minimal ambient types for the `osc` npm package — it ships none of its
 * own. Like `midi` (see types/midi.d.ts), `osc` assigns its exports onto a
 * shared object at runtime (`var osc = osc || {}`, then `osc.UDPPort = ...`)
 * rather than a static object literal — Node's ESM interop can't statically
 * detect named exports for a module shaped like that, so
 * `import { UDPPort } from 'osc'` compiles fine but throws `SyntaxError: The
 * requested module 'osc' does not provide an export named 'UDPPort'` at
 * runtime. Must be a default import (`import osc from 'osc'`, then
 * `osc.UDPPort`), which always gets the whole `module.exports` object
 * regardless of static analysis.
 */
declare module 'osc' {
  export interface OscMessage {
    address: string;
    args: unknown[];
  }

  export interface UDPPortOptions {
    localAddress?: string;
    localPort?: number;
    remoteAddress?: string;
    remotePort?: number;
    metadata?: boolean;
  }

  class UDPPort {
    constructor(options: UDPPortOptions);
    open(): void;
    close(): void;
    send(message: OscMessage, address?: string, port?: number): void;
    on(event: 'ready', listener: () => void): void;
    on(event: 'message', listener: (message: OscMessage) => void): void;
    on(event: 'error', listener: (err: Error) => void): void;
    once(event: 'ready', listener: () => void): void;
    once(event: 'error', listener: (err: Error) => void): void;
  }

  const osc: { UDPPort: typeof UDPPort };
  export default osc;
}
