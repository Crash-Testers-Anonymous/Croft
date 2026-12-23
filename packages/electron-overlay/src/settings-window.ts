import { fileURLToPath } from 'node:url';
import { BrowserWindow } from 'electron';

const PRELOAD_PATH = fileURLToPath(new URL('./preload.cjs', import.meta.url));
const SETTINGS_HTML_PATH = fileURLToPath(new URL('../renderer/settings.html', import.meta.url));

let settingsWindow: BrowserWindow | null = null;

export function openSettingsWindow(): BrowserWindow {
  if (settingsWindow && !settingsWindow.isDestroyed()) {
    settingsWindow.show();
    settingsWindow.focus();
    return settingsWindow;
  }

  settingsWindow = new BrowserWindow({
    width: 520,
    height: 680,
    title: 'StreamTool Overlay Settings',
    webPreferences: {
      preload: PRELOAD_PATH,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  settingsWindow.setMenuBarVisibility(false);
  settingsWindow.loadFile(SETTINGS_HTML_PATH);
  settingsWindow.on('closed', () => {
    settingsWindow = null;
  });

  return settingsWindow;
}

export function getSettingsWindow(): BrowserWindow | null {
  return settingsWindow;
}
