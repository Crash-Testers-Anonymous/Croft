/**
 * Presses keys with what each system already has, so the app needs no native module: PowerShell with
 * SendInput on Windows (scan codes, which games read), CoreGraphics through osascript on macOS (needs
 * the Accessibility permission), xdotool on Linux with X11.
 *
 * Keys arrive here only after key-helper.ts checked them against its fixed list, and are looked up in
 * a table; nothing that came over the network is ever part of a script or an argument.
 */
import { type ChildProcessWithoutNullStreams, execFile, spawn } from 'node:child_process';
import { createInterface, type Interface } from 'node:readline';
import { promisify } from 'node:util';

const run = promisify(execFile);
const TIMEOUT_MS = 3000;

export interface KeyPresser {
  isInFront(titlePart: string): Promise<boolean>;
  down(key: string): Promise<void>;
  up(key: string): Promise<void>;
  /** Lets go of every key that can ever be pressed. */
  releaseAll(): Promise<void>;
}

const contains = (title: string, part: string) =>
  title.toLowerCase().includes(part.trim().toLowerCase());

// --- Windows ---

/** Set 1 scan codes; the arrows need the "extended" flag. */
const WINDOWS_CODES: Record<string, number> = {
  escape: 0x01,
  tab: 0x0f,
  shift: 0x2a,
  space: 0x39,
  up: 0xe048,
  down: 0xe050,
  left: 0xe04b,
  right: 0xe04d,
  '0': 0x0b,
  ...Object.fromEntries([...'123456789'].map((c, i) => [c, 0x02 + i])),
  ...Object.fromEntries([...'qwertyuiop'].map((c, i) => [c, 0x10 + i])),
  ...Object.fromEntries([...'asdfghjkl'].map((c, i) => [c, 0x1e + i])),
  ...Object.fromEntries([...'zxcvbnm'].map((c, i) => [c, 0x2c + i])),
};

/** Reads "title", "down <code>" and "up <code>" line by line, so a press takes a millisecond and not
 * a PowerShell start. */
export const WINDOWS_SCRIPT = `
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Text;
public static class CroftKeys {
  [StructLayout(LayoutKind.Sequential)] struct KEYBDINPUT { public ushort wVk; public ushort wScan; public uint dwFlags; public uint time; public IntPtr dwExtraInfo; }
  [StructLayout(LayoutKind.Sequential)] struct MOUSEINPUT { public int dx; public int dy; public uint mouseData; public uint dwFlags; public uint time; public IntPtr dwExtraInfo; }
  [StructLayout(LayoutKind.Explicit)] struct UNION { [FieldOffset(0)] public MOUSEINPUT mi; [FieldOffset(0)] public KEYBDINPUT ki; }
  [StructLayout(LayoutKind.Sequential)] struct INPUT { public uint type; public UNION u; }
  [DllImport("user32.dll", SetLastError = true)] static extern uint SendInput(uint n, INPUT[] inputs, int size);
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr window, StringBuilder text, int max);
  public static bool Key(int code, bool up) {
    INPUT[] inputs = new INPUT[1];
    inputs[0].type = 1;
    inputs[0].u.ki.wScan = (ushort)(code & 0xff);
    inputs[0].u.ki.dwFlags = 8u | (code > 0xff ? 1u : 0u) | (up ? 2u : 0u);
    return SendInput(1, inputs, Marshal.SizeOf(typeof(INPUT))) == 1;
  }
  public static string Title() {
    StringBuilder text = new StringBuilder(512);
    GetWindowText(GetForegroundWindow(), text, 512);
    return text.ToString().Replace("\\r", " ").Replace("\\n", " ");
  }
}
'@
[Console]::OutputEncoding = [Text.Encoding]::UTF8
[Console]::Out.WriteLine('ready')
$held = @{}
try {
while ($null -ne ($line = [Console]::In.ReadLine())) {
  $part = $line.Split(' ')
  if ($part[0] -eq 'title') { [Console]::Out.WriteLine('=' + [CroftKeys]::Title()) }
  elseif ($part[0] -eq 'down' -or $part[0] -eq 'up') {
    $code = [int]$part[1]
    if ($part[0] -eq 'down') { $held[$code] = $true }
    $done = [CroftKeys]::Key($code, $part[0] -eq 'up')
    if ($done -and $part[0] -eq 'up') { $held.Remove($code) }
    if ($done) { [Console]::Out.WriteLine('ok') } else { [Console]::Out.WriteLine('blocked') }
  }
}
} finally {
  # The app is gone, or this script stops: nothing may stay pressed.
  foreach ($code in @($held.Keys)) { [void][CroftKeys]::Key($code, $true) }
}
`;

class WindowsPresser implements KeyPresser {
  private child: ChildProcessWithoutNullStreams | null = null;
  private lines: Interface | null = null;
  /** One question at a time; each waits for the answer of the one before. */
  private queue: Promise<unknown> = Promise.resolve();

  private async ask(line: string): Promise<string> {
    const answer = this.queue.then(async () => {
      if (!this.child) {
        const encoded = Buffer.from(WINDOWS_SCRIPT, 'utf16le').toString('base64');
        const child = spawn('powershell.exe', [
          '-NoProfile',
          '-NonInteractive',
          '-EncodedCommand',
          encoded,
        ]);
        this.child = child;
        this.lines = createInterface({ input: child.stdout });
        // Only when it is still the current one: a slow one may already have been replaced.
        const gone = () => {
          if (this.child !== child) return;
          this.child = null;
          this.lines = null;
        };
        child.on('exit', gone);
        child.on('error', gone);
        child.stdin.on('error', gone);
        await this.nextLine(15_000); // "ready", after compiling the few lines of C#
      }
      const next = this.nextLine(TIMEOUT_MS);
      this.child?.stdin.write(`${line}\n`);
      return next;
    });
    this.queue = answer.catch(() => {});
    return answer;
  }

  private nextLine(timeoutMs: number): Promise<string> {
    return new Promise((resolve, reject) => {
      const lines = this.lines;
      if (!lines) return reject(new Error('PowerShell did not start'));
      const timer = setTimeout(() => {
        // Closing its input makes the script release its keys and end; the next key starts a new one.
        this.child?.stdin.end();
        this.child = null;
        this.lines = null;
        reject(new Error('PowerShell did not answer'));
      }, timeoutMs);
      lines.once('line', (text) => {
        clearTimeout(timer);
        resolve(text);
      });
    });
  }

  async isInFront(titlePart: string): Promise<boolean> {
    return contains((await this.ask('title')).slice(1), titlePart);
  }

  private async press(word: 'down' | 'up', key: string): Promise<void> {
    if ((await this.ask(`${word} ${WINDOWS_CODES[key]}`)) !== 'ok') {
      throw new Error('Windows blocked the key; is the game running as administrator?');
    }
  }

  down = (key: string) => this.press('down', key);
  up = (key: string) => this.press('up', key);
  async releaseAll(): Promise<void> {
    for (const key of Object.keys(WINDOWS_CODES)) await this.up(key);
  }
}

// --- macOS ---

const MAC_CODES: Record<string, number> = {
  a: 0,
  s: 1,
  d: 2,
  f: 3,
  h: 4,
  g: 5,
  z: 6,
  x: 7,
  c: 8,
  v: 9,
  b: 11,
  q: 12,
  w: 13,
  e: 14,
  r: 15,
  y: 16,
  t: 17,
  '1': 18,
  '2': 19,
  '3': 20,
  '4': 21,
  '6': 22,
  '5': 23,
  '9': 25,
  '7': 26,
  '8': 28,
  '0': 29,
  o: 31,
  u: 32,
  i: 34,
  p: 35,
  l: 37,
  j: 38,
  k: 40,
  n: 45,
  m: 46,
  tab: 48,
  space: 49,
  escape: 53,
  shift: 56,
  left: 123,
  right: 124,
  down: 125,
  up: 126,
};

const FRONT_TITLE = `tell application "System Events"
  set p to first application process whose frontmost is true
  set t to name of p
  try
    set t to t & " " & (name of front window of p)
  end try
  return t
end tell`;

/** `post` false builds the events without sending them, for the test. */
export function macKeyScript(codes: number[], isDown: boolean, post: boolean): string {
  return `ObjC.import('ApplicationServices');
const events = ${JSON.stringify(codes)}.map((code) => $.CGEventCreateKeyboardEvent($(), code, ${isDown}));
${post ? '$.AXIsProcessTrusted() ? (events.forEach((e) => $.CGEventPost($.kCGHIDEventTap, e)), "ok") : "not trusted"' : 'events.length + " ok"'}`;
}

class MacPresser implements KeyPresser {
  private async script(source: string): Promise<string> {
    const { stdout } = await run('osascript', ['-e', source], { timeout: TIMEOUT_MS });
    return stdout.trim();
  }

  async isInFront(titlePart: string): Promise<boolean> {
    return contains(await this.script(FRONT_TITLE), titlePart);
  }

  private async press(isDown: boolean, ...keys: string[]): Promise<void> {
    const { stdout } = await run(
      'osascript',
      [
        '-l',
        'JavaScript',
        '-e',
        macKeyScript(
          keys.map((k) => MAC_CODES[k]),
          isDown,
          true,
        ),
      ],
      { timeout: TIMEOUT_MS },
    );
    if (stdout.trim() !== 'ok') {
      throw new Error('allow this app under System Settings, Privacy & Security, Accessibility');
    }
  }

  down = (key: string) => this.press(true, key);
  up = (key: string) => this.press(false, key);
  releaseAll = () => this.press(false, ...Object.keys(MAC_CODES));
}

// --- Linux ---

const LINUX_NAMES: Record<string, string> = {
  shift: 'Shift_L',
  tab: 'Tab',
  escape: 'Escape',
  up: 'Up',
  down: 'Down',
  left: 'Left',
  right: 'Right',
};

class LinuxPresser implements KeyPresser {
  async isInFront(titlePart: string): Promise<boolean> {
    const { stdout } = await run('xdotool', ['getactivewindow', 'getwindowname'], {
      timeout: TIMEOUT_MS,
    });
    return contains(stdout, titlePart);
  }

  private async press(word: 'keydown' | 'keyup', key: string): Promise<void> {
    await run('xdotool', [word, LINUX_NAMES[key] ?? key], { timeout: TIMEOUT_MS });
  }

  down = (key: string) => this.press('keydown', key);
  up = (key: string) => this.press('keyup', key);
  async releaseAll(): Promise<void> {
    const names = Object.keys(MAC_CODES).map((key) => LINUX_NAMES[key] ?? key);
    await run('xdotool', ['keyup', ...names], { timeout: TIMEOUT_MS });
  }
}

/** For the tests: every allowed key has a code on every system. */
export const KEY_TABLES = { windows: WINDOWS_CODES, mac: MAC_CODES };

export function createKeyPresser(platform: NodeJS.Platform): KeyPresser {
  if (platform === 'win32') return new WindowsPresser();
  if (platform === 'darwin') return new MacPresser();
  return new LinuxPresser();
}
