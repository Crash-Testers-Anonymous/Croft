export interface Bounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface OverlayWindowConfig {
  id: string;
  /** Path on the overlays service, e.g. "/overlays/alert-box" or "/overlays/user/my-overlay". */
  path: string;
  label: string;
  x: number;
  y: number;
  width: number;
  height: number;
  clickThrough: boolean;
  visible: boolean;
}

export interface AppConfig {
  baseUrl: string;
  /** The overlays service's OVERLAYS_TOKEN, appended to every overlay URL. */
  token?: string;
  overlays: OverlayWindowConfig[];
}

/** Entry from the overlays service's GET /overlays endpoint. */
export interface AvailableOverlay {
  name: string;
  type: 'builtin' | 'user';
  url: string;
  eventTypes: string[] | '*';
}

export interface RendererState {
  baseUrl: string;
  token: string;
  overlays: OverlayWindowConfig[];
}
