/** Minimal ambient types for the `osc` npm package — it ships none of its own. */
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

  export class UDPPort {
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
}
