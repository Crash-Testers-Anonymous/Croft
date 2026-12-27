import { randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { app } from 'electron';
import { ALLOWED_KEYS, type KeySettings } from './key-helper.js';
import type { AppConfig, OverlayWindowConfig } from './types.js';

const DEFAULT_BASE_URL = 'http://localhost:4007';

function defaultConfig(): AppConfig {
  return { baseUrl: DEFAULT_BASE_URL, overlays: [] };
}

/** config.json is a plain file on disk — a hand-edited base URL gets the same check as a typed one. */
function isUsableBaseUrl(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  try {
    const { protocol } = new URL(value);
    return protocol === 'http:' || protocol === 'https:';
  } catch {
    return false;
  }
}

/** Also for a hand-edited file: unknown keys are dropped. */
export function readKeySettings(raw: Partial<KeySettings> | undefined): KeySettings {
  return {
    token: typeof raw?.token === 'string' ? raw.token.trim() : '',
    windowTitle: typeof raw?.windowTitle === 'string' ? raw.windowTitle.trim() : '',
    keys: Array.isArray(raw?.keys) ? ALLOWED_KEYS.filter((k) => raw.keys?.includes(k)) : [],
  };
}

function configPath(): string {
  return join(app.getPath('userData'), 'config.json');
}

export class ConfigStore {
  private config: AppConfig;
  private readonly path: string;

  private constructor(config: AppConfig, path: string) {
    this.config = config;
    this.path = path;
  }

  static async load(): Promise<ConfigStore> {
    const path = configPath();
    try {
      const raw = await readFile(path, 'utf8');
      const parsed = JSON.parse(raw) as Partial<AppConfig>;
      const config: AppConfig = {
        baseUrl: isUsableBaseUrl(parsed.baseUrl) ? parsed.baseUrl : DEFAULT_BASE_URL,
        token: typeof parsed.token === 'string' ? parsed.token : undefined,
        overlays: Array.isArray(parsed.overlays) ? parsed.overlays : [],
        keys: readKeySettings(parsed.keys),
      };
      return new ConfigStore(config, path);
    } catch {
      // Missing or corrupt config — first run, or a bad edit. Start fresh
      // rather than crashing the app on launch.
      return new ConfigStore(defaultConfig(), path);
    }
  }

  private async persist(): Promise<void> {
    await mkdir(dirname(this.path), { recursive: true });
    await writeFile(this.path, JSON.stringify(this.config, null, 2), 'utf8');
  }

  getBaseUrl(): string {
    return this.config.baseUrl;
  }

  getToken(): string | undefined {
    return this.config.token;
  }

  /**
   * Constrained to http/https: this value becomes the origin every overlay window is pinned to,
   * and a `file://` base would turn the overlay windows into a local-file viewer. Rejected rather
   * than silently coerced so the settings UI can surface why it didn't take.
   */
  async setConnection(baseUrl: string, token: string): Promise<void> {
    let parsed: URL;
    try {
      parsed = new URL(baseUrl);
    } catch {
      throw new Error(`"${baseUrl}" is not a valid URL.`);
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw new Error(`Overlays service URL must be http or https, got "${parsed.protocol}".`);
    }
    this.config.baseUrl = parsed.toString();
    this.config.token = token.trim() || undefined;
    await this.persist();
  }

  getKeySettings(): KeySettings {
    return readKeySettings(this.config.keys);
  }

  async setKeySettings(keys: Partial<KeySettings>): Promise<void> {
    this.config.keys = readKeySettings(keys);
    await this.persist();
  }

  getOverlays(): OverlayWindowConfig[] {
    return this.config.overlays;
  }

  async addOverlay(path: string, label: string): Promise<OverlayWindowConfig> {
    const overlay: OverlayWindowConfig = {
      id: randomUUID(),
      path,
      label,
      x: 100,
      y: 100,
      width: 480,
      height: 320,
      clickThrough: false,
      visible: true,
    };
    this.config.overlays.push(overlay);
    await this.persist();
    return overlay;
  }

  async removeOverlay(id: string): Promise<void> {
    this.config.overlays = this.config.overlays.filter((o) => o.id !== id);
    await this.persist();
  }

  async updateOverlay(id: string, patch: Partial<OverlayWindowConfig>): Promise<void> {
    const overlay = this.config.overlays.find((o) => o.id === id);
    if (!overlay) return;
    Object.assign(overlay, patch);
    await this.persist();
  }
}
