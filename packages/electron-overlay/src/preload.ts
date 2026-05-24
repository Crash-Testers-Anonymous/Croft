import { contextBridge, ipcRenderer } from 'electron';
import type { AvailableOverlay, RendererState } from './types.js';

const api = {
  getState: (): Promise<RendererState> => ipcRenderer.invoke('state:get'),
  setBaseUrl: (baseUrl: string): Promise<RendererState> =>
    ipcRenderer.invoke('base-url:set', baseUrl),
  fetchAvailableOverlays: (): Promise<{ overlays?: AvailableOverlay[]; error?: string }> =>
    ipcRenderer.invoke('overlays:fetch-available'),
  addOverlay: (path: string, label: string): Promise<RendererState> =>
    ipcRenderer.invoke('overlays:add', path, label),
  removeOverlay: (id: string): Promise<RendererState> => ipcRenderer.invoke('overlays:remove', id),
  toggleVisible: (id: string): Promise<RendererState> =>
    ipcRenderer.invoke('overlays:toggle-visible', id),
  toggleClickThrough: (id: string): Promise<RendererState> =>
    ipcRenderer.invoke('overlays:toggle-click-through', id),
  onStateChanged: (callback: (state: RendererState) => void): (() => void) => {
    const listener = (_event: unknown, state: RendererState) => callback(state);
    ipcRenderer.on('state:changed', listener);
    return () => ipcRenderer.removeListener('state:changed', listener);
  },
};

export type StreamtoolApi = typeof api;

contextBridge.exposeInMainWorld('streamtool', api);
