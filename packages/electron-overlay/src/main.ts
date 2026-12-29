import { join } from 'node:path';
import { app, type IpcMainInvokeEvent, ipcMain } from 'electron';
import { ConfigStore } from './config-store.js';
import { ALLOWED_KEYS, KeyHelper, type KeySettings } from './key-helper.js';
import { createKeyPresser } from './key-presser.js';
import { OverlayWindowManager } from './overlay-window.js';
import { getSettingsWindow, openSettingsWindow } from './settings-window.js';
import { AppTray } from './tray.js';
import type { Bounds, RendererState } from './types.js';

// Transparent windows need this on many Linux compositors.
if (process.platform === 'linux') app.commandLine.appendSwitch('enable-transparent-visuals');

// The app was called StreamTool Overlay: its settings stay where they are.
app.setPath('userData', join(app.getPath('appData'), 'StreamTool Overlay'));

const gotLock = app.requestSingleInstanceLock();

if (!gotLock) {
  app.quit();
} else {
  let store: ConfigStore;
  let manager: OverlayWindowManager;
  let tray: AppTray;
  const keyHelper = new KeyHelper(createKeyPresser(process.platform), () => broadcastState());
  // Never leave a key pressed down behind.
  let released = false;
  app.on('before-quit', (event) => {
    if (released) return;
    event.preventDefault();
    void keyHelper.stop().finally(() => {
      released = true;
      app.quit();
    });
  });

  app.on('second-instance', () => {
    openSettingsWindow();
  });

  // Overlay windows are skipTaskbar and the settings window is one BrowserWindow
  // among several — closing it should not kill the overlays still on screen.
  // The app quits only via the tray's Quit item.
  app.on('window-all-closed', () => {});

  app.on('activate', () => {
    openSettingsWindow();
  });

  app.whenReady().then(async () => {
    store = await ConfigStore.load();
    manager = new OverlayWindowManager(store);
    manager.restoreAll();

    tray = new AppTray({
      store,
      manager,
      openSettings: () => openSettingsWindow(),
      onToggleVisible: (id) => toggleVisible(id),
      onToggleClickThrough: (id) => toggleClickThrough(id),
    });

    registerIpcHandlers();
    openSettingsWindow();
  });

  function getRendererState(): RendererState {
    return {
      baseUrl: store.getBaseUrl(),
      token: store.getToken() ?? '',
      overlays: store.getOverlays(),
      keyHelper: {
        ...store.getKeySettings(),
        on: keyHelper.on,
        status: keyHelper.status,
        allowed: ALLOWED_KEYS,
      },
    };
  }

  function broadcastState(): void {
    const win = getSettingsWindow();
    if (win && !win.isDestroyed()) win.webContents.send('state:changed', getRendererState());
  }

  async function toggleVisible(id: string): Promise<void> {
    const overlay = store.getOverlays().find((o) => o.id === id);
    if (!overlay) return;
    if (manager.isOpen(id)) {
      manager.close(id);
      await store.updateOverlay(id, { visible: false });
    } else {
      manager.open(overlay);
      await store.updateOverlay(id, { visible: true });
    }
    tray.refresh();
    broadcastState();
  }

  async function toggleClickThrough(id: string): Promise<void> {
    const overlay = store.getOverlays().find((o) => o.id === id);
    if (!overlay) return;
    const next = !overlay.clickThrough;
    manager.setClickThrough(id, next);
    await store.updateOverlay(id, { clickThrough: next });
    tray.refresh();
    broadcastState();
  }

  function registerIpcHandlers(): void {
    ipcMain.handle('state:get', () => getRendererState());

    ipcMain.handle(
      'keys:set',
      async (_event: IpcMainInvokeEvent, settings: Partial<KeySettings>, on: boolean) => {
        await keyHelper.stop();
        await store.setKeySettings(settings);
        if (on) await keyHelper.start(store.getBaseUrl(), store.getKeySettings());
        broadcastState();
        return getRendererState();
      },
    );

    ipcMain.handle(
      'connection:set',
      async (_event: IpcMainInvokeEvent, baseUrl: string, token: string) => {
        await store.setConnection(baseUrl, token);
        manager.reloadAll();
        broadcastState();
        return getRendererState();
      },
    );

    ipcMain.handle(
      'overlays:set-bounds',
      async (_event: IpcMainInvokeEvent, id: string, bounds: Bounds) => {
        const { x, y, width, height } = bounds;
        if (![x, y, width, height].every(Number.isFinite) || width < 50 || height < 50) {
          throw new Error('Position and size must be numbers, at least 50x50.');
        }
        const next = {
          x: Math.round(x),
          y: Math.round(y),
          width: Math.round(width),
          height: Math.round(height),
        };
        manager.setBounds(id, next);
        await store.updateOverlay(id, next);
        broadcastState();
        return getRendererState();
      },
    );

    ipcMain.handle('overlays:fetch-available', async () => {
      try {
        const res = await fetch(new URL('/overlays', store.getBaseUrl()));
        if (!res.ok) return { error: `HTTP ${res.status}` };
        return { overlays: await res.json() };
      } catch (err) {
        return { error: err instanceof Error ? err.message : String(err) };
      }
    });

    ipcMain.handle(
      'overlays:add',
      async (_event: IpcMainInvokeEvent, path: string, label: string) => {
        const overlay = await store.addOverlay(path, label);
        manager.open(overlay);
        tray.refresh();
        broadcastState();
        return getRendererState();
      },
    );

    ipcMain.handle('overlays:remove', async (_event: IpcMainInvokeEvent, id: string) => {
      manager.close(id);
      await store.removeOverlay(id);
      tray.refresh();
      broadcastState();
      return getRendererState();
    });

    ipcMain.handle('overlays:toggle-visible', async (_event: IpcMainInvokeEvent, id: string) => {
      await toggleVisible(id);
      return getRendererState();
    });

    ipcMain.handle(
      'overlays:toggle-click-through',
      async (_event: IpcMainInvokeEvent, id: string) => {
        await toggleClickThrough(id);
        return getRendererState();
      },
    );
  }
}
