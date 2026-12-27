import { fileURLToPath } from 'node:url';

export const PORT = Number(process.env.PORT ?? 4007);

// public/ ships built-in overlay assets (streamtool.js + overlays/<name>/*)
// alongside the compiled dist/ output — resolve it relative to this file
// rather than cwd so it works the same in `tsx watch` and the built image.
export const PUBLIC_DIR = fileURLToPath(new URL('../public', import.meta.url));
export const BUILTIN_OVERLAYS_DIR = fileURLToPath(new URL('../public/overlays', import.meta.url));

// Mounted volume — streamers drop overlay HTML files here. Auto-discovered
// on startup and watched for changes. See packages/overlays/Dockerfile /
// docker-compose.yml for the volume mount.
export const USER_OVERLAYS_DIR =
  process.env.USER_OVERLAYS_DIR ?? fileURLToPath(new URL('../user', import.meta.url));

// Shared secret gating the overlay WS firehose and mutating REST endpoints.
// Unset = no auth, same "fine for local dev" convention as core's
// CORE_WS_TOKEN — but overlays ship chat/donor PII over an unauthenticated
// WS with no CORS protection, so this should always be set outside dev.
export const OVERLAYS_TOKEN = process.env.OVERLAYS_TOKEN;

/** Public pronoun service the chat overlays' pronouns come from, when switched on. */
export const PRONOUNS_API_URL = process.env.PRONOUNS_API_URL ?? 'https://pronouns.alejo.io/api';
