/** Minimal ambient types for the `midi` npm package (node-midi) — it ships none of its own. */
declare module 'midi' {
  export class Input {
    getPortCount(): number;
    getPortName(port: number): string;
    openPort(port: number): void;
    closePort(): void;
    on(event: 'message', listener: (deltaTime: number, message: number[]) => void): void;
  }

  export class Output {
    getPortCount(): number;
    getPortName(port: number): string;
    openPort(port: number): void;
    closePort(): void;
    sendMessage(message: number[]): void;
  }
}
