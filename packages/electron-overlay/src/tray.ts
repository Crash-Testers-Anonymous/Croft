import { fileURLToPath } from 'node:url';
import { app, Menu, type MenuItemConstructorOptions, nativeImage, Tray } from 'electron';
import type { ConfigStore } from './config-store.js';
import type { OverlayWindowManager } from './overlay-window.js';

// Deliberately NOT under build/ — that's electron-builder's buildResourcesDir, which it
// explicitly excludes from the packaged app (it injects a `!build{,/**/*}` pattern, see
// app-builder-lib/out/fileMatcher.js). build/icon.png is fine there because it's only read at
// build time to make the installer icon; this one is read at runtime, so it has to ship inside
// the app. Loading it from build/ works under `electron .` and silently yields a blank tray icon
// in the packaged app.
const TRAY_ICON_PATH = fileURLToPath(new URL('../assets/tray-icon.png', import.meta.url));

export interface TrayDeps {
  store: ConfigStore;
  manager: OverlayWindowManager;
  openSettings: () => void;
  onToggleVisible: (id: string) => void | Promise<void>;
  onToggleClickThrough: (id: string) => void | Promise<void>;
}

export class AppTray {
  private readonly tray: Tray;

  constructor(private readonly deps: TrayDeps) {
    this.tray = new Tray(nativeImage.createFromPath(TRAY_ICON_PATH));
    this.tray.setToolTip('StreamTool Overlay');
    this.tray.on('click', () => this.deps.openSettings());
    this.refresh();
  }

  refresh(): void {
    const { store, manager, openSettings, onToggleVisible, onToggleClickThrough } = this.deps;
    const overlays = store.getOverlays();

    const overlayItems: MenuItemConstructorOptions[] =
      overlays.length === 0
        ? [{ label: 'No overlays configured', enabled: false }]
        : overlays.map((overlay) => ({
            label: overlay.label,
            submenu: [
              {
                label: manager.isOpen(overlay.id) ? 'Hide' : 'Show',
                click: () => onToggleVisible(overlay.id),
              },
              {
                label: 'Click-through',
                type: 'checkbox',
                checked: overlay.clickThrough,
                click: () => onToggleClickThrough(overlay.id),
              },
            ],
          }));

    this.tray.setContextMenu(
      Menu.buildFromTemplate([
        { label: 'Open Settings…', click: () => openSettings() },
        { type: 'separator' },
        ...overlayItems,
        { type: 'separator' },
        { label: 'Quit', click: () => app.quit() },
      ]),
    );
  }

  destroy(): void {
    this.tray.destroy();
  }
}
