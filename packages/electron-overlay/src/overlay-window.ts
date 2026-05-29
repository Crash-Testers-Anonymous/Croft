import { BrowserWindow } from 'electron';
import type { ConfigStore } from './config-store.js';
import type { OverlayWindowConfig } from './types.js';

const BOUNDS_SAVE_DEBOUNCE_MS = 500;

/**
 * Owns the live BrowserWindow for each configured overlay. ConfigStore owns
 * the on-disk truth (position, size, click-through, visibility); this class
 * only reflects it into actual windows and reports bounds changes back.
 */
export class OverlayWindowManager {
  private readonly windows = new Map<string, BrowserWindow>();
  private readonly saveTimers = new Map<string, ReturnType<typeof setTimeout>>();

  constructor(private readonly store: ConfigStore) {}

  restoreAll(): void {
    for (const overlay of this.store.getOverlays()) {
      if (overlay.visible) this.open(overlay);
    }
  }

  isOpen(id: string): boolean {
    const win = this.windows.get(id);
    return !!win && !win.isDestroyed();
  }

  open(overlay: OverlayWindowConfig): BrowserWindow {
    const existing = this.windows.get(overlay.id);
    if (existing && !existing.isDestroyed()) {
      existing.show();
      return existing;
    }

    const win = new BrowserWindow({
      x: overlay.x,
      y: overlay.y,
      width: overlay.width,
      height: overlay.height,
      frame: false,
      transparent: true,
      hasShadow: false,
      resizable: true,
      movable: true,
      fullscreenable: false,
      skipTaskbar: true,
      backgroundColor: '#00000000',
      title: overlay.label,
      webPreferences: {
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
      },
    });

    win.removeMenu();
    // 'screen-saver' level keeps the overlay visible above fullscreen apps
    // (games, OBS) on macOS — the whole point of this window.
    win.setAlwaysOnTop(true, 'screen-saver');
    win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
    win.setIgnoreMouseEvents(overlay.clickThrough, { forward: true });

    // Overlay windows render remote HTML, including user-supplied overlays the streamer may have
    // pasted in from anywhere. There's no preload here, so that content has no IPC surface and
    // can't reach the main process — but it can still try to navigate this window or spawn new
    // ones, and an always-on-top, frameless, click-through window pointed at arbitrary content is
    // a clickjacking surface. Pin it to the overlays service: deny window.open outright, and
    // block any navigation that leaves the configured origin.
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    win.webContents.on('will-navigate', (event, url) => {
      if (!this.isWithinBase(url)) {
        console.warn(`[overlay] blocked navigation to ${url} (outside configured overlays origin)`);
        event.preventDefault();
      }
    });

    win.on('moved', () => this.scheduleBoundsSave(overlay.id, win));
    win.on('resized', () => this.scheduleBoundsSave(overlay.id, win));
    win.on('closed', () => {
      this.windows.delete(overlay.id);
    });

    this.load(win, overlay.path);

    this.windows.set(overlay.id, win);
    return win;
  }

  close(id: string): void {
    const win = this.windows.get(id);
    if (win && !win.isDestroyed()) win.close();
    this.windows.delete(id);
  }

  closeAll(): void {
    for (const id of [...this.windows.keys()]) this.close(id);
  }

  setClickThrough(id: string, clickThrough: boolean): void {
    const win = this.windows.get(id);
    if (win && !win.isDestroyed()) win.setIgnoreMouseEvents(clickThrough, { forward: true });
  }

  /** Reloads every open window against the current base URL — used after the base URL changes. */
  reloadAll(): void {
    for (const [id, win] of this.windows) {
      const overlay = this.store.getOverlays().find((o) => o.id === id);
      if (overlay && !win.isDestroyed()) this.load(win, overlay.path);
    }
  }

  /**
   * A path that won't resolve inside the configured origin leaves the window blank rather than
   * throwing — this runs from IPC handlers, and rejecting there would surface as an unhandled
   * rejection in the settings renderer instead of something the streamer can act on.
   */
  private load(win: BrowserWindow, path: string): void {
    const url = this.resolveUrl(path);
    if (!url) {
      console.warn(`[overlay] refusing to load "${path}" — outside the configured overlays origin`);
      return;
    }
    win.loadURL(url);
  }

  /**
   * `new URL(path, base)` silently ignores `base` when `path` is itself absolute, so a stored
   * path of "https://elsewhere/" would escape the configured overlays service entirely. The
   * overlays service only ever returns relative paths today ("/overlays/<name>"), so this isn't
   * reachable through the normal add flow — but the stored config is a plain JSON file and the
   * available-overlays list comes off the network, so neither is a source worth trusting blindly.
   */
  private resolveUrl(path: string): string | null {
    try {
      const base = this.store.getBaseUrl();
      const resolved = new URL(path, base);
      if (resolved.origin !== new URL(base).origin) return null;
      return resolved.toString();
    } catch {
      return null;
    }
  }

  /** Shared by the will-navigate guard; tolerates an unparseable URL by refusing it. */
  private isWithinBase(url: string): boolean {
    try {
      return new URL(url).origin === new URL(this.store.getBaseUrl()).origin;
    } catch {
      return false;
    }
  }

  private scheduleBoundsSave(id: string, win: BrowserWindow): void {
    const existing = this.saveTimers.get(id);
    if (existing) clearTimeout(existing);
    const timer = setTimeout(() => {
      this.saveTimers.delete(id);
      if (win.isDestroyed()) return;
      void this.store.updateOverlay(id, win.getBounds());
    }, BOUNDS_SAVE_DEBOUNCE_MS);
    this.saveTimers.set(id, timer);
  }
}
