/**
 * Test helper: runs a built-in overlay's script.js against a minimal stand-in DOM, so its
 * behaviour can be tested with vitest's fake timers. Only what the screen-game scripts use.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

class FakeElement {
  className = '';
  textContent = '';
  innerHTML = '';
  hidden = false;
  src = '';
  offsetWidth = 0;
  parent: FakeElement | null = null;
  children: FakeElement[] = [];
  style: Record<string, unknown> & { setProperty(k: string, v: string): void } = {
    setProperty(this: Record<string, unknown>, k: string, v: string) {
      this[k] = v;
    },
  };
  classList = {
    add: (...names: string[]) => this.setClasses([...this.classes(), ...names]),
    remove: (...names: string[]) =>
      this.setClasses(this.classes().filter((c) => !names.includes(c))),
    toggle: (name: string, on: boolean) =>
      on ? this.classList.add(name) : this.classList.remove(name),
    contains: (name: string) => this.classes().includes(name),
  };
  private classes() {
    return this.className.split(' ').filter(Boolean);
  }
  private setClasses(list: string[]) {
    this.className = [...new Set(list)].join(' ');
  }
  get isConnected() {
    return this.parent !== null;
  }
  append(...nodes: FakeElement[]) {
    for (const n of nodes) this.appendChild(n);
  }
  appendChild(n: FakeElement) {
    n.parent = this;
    this.children.push(n);
    return n;
  }
  remove() {
    if (this.parent) this.parent.children = this.parent.children.filter((c) => c !== this);
    this.parent = null;
  }
}

export function loadOverlay(
  name: string,
  options: { search?: string; state?: () => unknown } = {},
) {
  const handlers = new Map<string, (e: { data: unknown }) => void>();
  const elements = new Map<string, FakeElement>();
  const element = (id: string) => {
    let found = elements.get(id);
    if (!found) {
      found = new FakeElement();
      elements.set(id, found);
    }
    return found;
  };
  let frame: ((now: number) => void) | null = null;
  let ready = () => {};
  const context = vm.createContext({
    Date,
    Math,
    URLSearchParams,
    console,
    location: { search: options.search ?? '' },
    window: { innerWidth: 1920 },
    document: { getElementById: element, createElement: () => new FakeElement() },
    performance: { now: () => Date.now() },
    requestAnimationFrame: (f: (now: number) => void) => {
      frame = f;
    },
    setTimeout: (f: () => void, ms: number) => setTimeout(f, ms),
    clearTimeout: (t: NodeJS.Timeout) => clearTimeout(t),
    setInterval: (f: () => void, ms: number) => setInterval(f, ms),
    fetch: async () => ({ ok: true, json: async () => options.state?.() ?? {} }),
    streamtool: {
      theme: { primary: '#38bdf8', secondary: '#6366f1', accent: '#fbbf24', dark: '#0f172a' },
      settings: () => {},
      ready: (f: () => void) => {
        ready = f;
      },
      on: (type: string, f: (e: { data: unknown }) => void) => handlers.set(type, f),
    },
  });
  const file = fileURLToPath(new URL(`../public/overlays/${name}/script.js`, import.meta.url));
  vm.runInContext(readFileSync(file, 'utf8'), context);

  return {
    element,
    send: (type: string, data: unknown) => handlers.get(type)?.({ data }),
    connect: () => ready(),
    /** Animation frames for `ms` of fake time. */
    async run(ms: number, advance: (step: number) => Promise<unknown>) {
      for (let t = 0; t < ms; t += 50) {
        await advance(50);
        const f = frame;
        frame = null;
        f?.(Date.now());
      }
    },
  };
}
