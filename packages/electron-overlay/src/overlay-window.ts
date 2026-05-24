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

    win.on('moved', () => this.scheduleBoundsSave(overlay.id, win));
    win.on('resized', () => this.scheduleBoundsSave(overlay.id, win));
    win.on('closed', () => {
      this.windows.delete(overlay.id);
    });

    win.loadURL(this.resolveUrl(overlay.path));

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
      if (overlay && !win.isDestroyed()) win.loadURL(this.resolveUrl(overlay.path));
    }
  }

  private resolveUrl(path: string): string {
    return new URL(path, this.store.getBaseUrl()).toString();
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
