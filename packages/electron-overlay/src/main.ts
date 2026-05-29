import { app, type IpcMainInvokeEvent, ipcMain } from 'electron';
import { ConfigStore } from './config-store.js';
import { OverlayWindowManager } from './overlay-window.js';
import { getSettingsWindow, openSettingsWindow } from './settings-window.js';
import { AppTray } from './tray.js';
import type { RendererState } from './types.js';

const gotLock = app.requestSingleInstanceLock();

if (!gotLock) {
  app.quit();
} else {
  let store: ConfigStore;
  let manager: OverlayWindowManager;
  let tray: AppTray;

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
    return { baseUrl: store.getBaseUrl(), overlays: store.getOverlays() };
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

    ipcMain.handle('base-url:set', async (_event: IpcMainInvokeEvent, baseUrl: string) => {
      await store.setBaseUrl(baseUrl);
      manager.reloadAll();
      broadcastState();
      return getRendererState();
    });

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
