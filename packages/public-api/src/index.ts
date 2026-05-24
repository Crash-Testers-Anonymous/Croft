import { config } from './config.js';
import { createHttpApp } from './http.js';

const app = createHttpApp();

app.listen(config.port, () => {
  console.log(`[public-api] listening on :${config.port} (core: ${config.coreUrl})`);
});
