// CommonJS on purpose (.cts -> dist/preload.cjs): a sandboxed renderer cannot load an ES module
// preload, and this package is "type": "module". As ESM the bridge silently never appeared and
// the whole settings window was dead.
import { contextBridge, ipcRenderer } from 'electron';
import type { AvailableOverlay, Bounds, RendererState } from './types.js' with {
  'resolution-mode': 'import',
};

const api = {
  getState: (): Promise<RendererState> => ipcRenderer.invoke('state:get'),
  setConnection: (baseUrl: string, token: string): Promise<RendererState> =>
    ipcRenderer.invoke('connection:set', baseUrl, token),
  fetchAvailableOverlays: (): Promise<{ overlays?: AvailableOverlay[]; error?: string }> =>
    ipcRenderer.invoke('overlays:fetch-available'),
  addOverlay: (path: string, label: string): Promise<RendererState> =>
    ipcRenderer.invoke('overlays:add', path, label),
  removeOverlay: (id: string): Promise<RendererState> => ipcRenderer.invoke('overlays:remove', id),
  setBounds: (id: string, bounds: Bounds): Promise<RendererState> =>
    ipcRenderer.invoke('overlays:set-bounds', id, bounds),
  toggleVisible: (id: string): Promise<RendererState> =>
    ipcRenderer.invoke('overlays:toggle-visible', id),
  setKeyHelper: (
    settings: { token: string; windowTitle: string; keys: string[] },
    on: boolean,
  ): Promise<RendererState> => ipcRenderer.invoke('keys:set', settings, on),
  toggleClickThrough: (id: string): Promise<RendererState> =>
    ipcRenderer.invoke('overlays:toggle-click-through', id),
  onStateChanged: (callback: (state: RendererState) => void): (() => void) => {
    const listener = (_event: unknown, state: RendererState) => callback(state);
    ipcRenderer.on('state:changed', listener);
    return () => ipcRenderer.removeListener('state:changed', listener);
  },
};

contextBridge.exposeInMainWorld('streamtool', api);
