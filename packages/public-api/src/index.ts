import { registerGracefulShutdown } from '@streamtool/shared';
import { config } from './config.js';
import { createHttpApp } from './http.js';

const app = createHttpApp();

const server = app.listen(config.port, () => {
  console.log(`[public-api] listening on :${config.port} (core: ${config.coreUrl})`);
});

// No Postgres/Redis here to close (see config.ts) — this is just "stop accepting new viewer
// requests, let in-flight ones finish" so a rolling deploy doesn't cut a viewer's redeem/song
// request off mid-response.
registerGracefulShutdown({ serviceName: 'public-api', server });
