/**
 * Minimal ambient types for the `midi` npm package (node-midi) — it ships
 * none of its own. `midi` is CommonJS with its exports assigned onto the
 * native binding object at runtime (`module.exports = midi`, see its
 * midi.js), not a static object literal — Node's ESM interop can't
 * statically detect named exports for a module shaped like that, so
 * `import { Input } from 'midi'` compiles fine but throws
 * `SyntaxError: The requested module 'midi' does not provide an export
 * named 'Input'` at runtime. Must be imported as a default import
 * (`import midi from 'midi'`, then `midi.Input`), which always gets the
 * whole `module.exports` object regardless of static analysis.
 */
declare module 'midi' {
  class Input {
    getPortCount(): number;
    getPortName(port: number): string;
    openPort(port: number): void;
    closePort(): void;
    on(event: 'message', listener: (deltaTime: number, message: number[]) => void): void;
  }

  class Output {
    getPortCount(): number;
    getPortName(port: number): string;
    openPort(port: number): void;
    closePort(): void;
    sendMessage(message: number[]): void;
  }

  const midi: { Input: typeof Input; Output: typeof Output };
  export default midi;
}
