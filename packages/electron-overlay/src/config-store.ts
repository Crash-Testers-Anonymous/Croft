import { randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { app } from 'electron';
import type { AppConfig, OverlayWindowConfig } from './types.js';

const DEFAULT_BASE_URL = 'http://localhost:4007';

function defaultConfig(): AppConfig {
  return { baseUrl: DEFAULT_BASE_URL, overlays: [] };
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
        baseUrl: typeof parsed.baseUrl === 'string' ? parsed.baseUrl : DEFAULT_BASE_URL,
        overlays: Array.isArray(parsed.overlays) ? parsed.overlays : [],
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

  async setBaseUrl(baseUrl: string): Promise<void> {
    this.config.baseUrl = baseUrl;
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
