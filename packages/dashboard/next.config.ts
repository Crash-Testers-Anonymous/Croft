import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  output: 'standalone',
  // `ws` (packages/dashboard/lib/core-ws-bridge.ts's server-side WS client to core) isn't on
  // Next's built-in serverExternalPackages allow-list (unlike `pg`, which is — see that list in
  // Next's own docs), so it needs to be listed here to stop Next bundling it into the route's own
  // server chunk and keep it a native `require` instead.
  //
  // Even with this, Next's file-tracer (which decides what `output: 'standalone'` copies into the
  // deployable image) misses `ws/index.js` itself — the file `ws`'s own package.json
  // "exports"."require" condition points at — while still correctly tracing every file
  // `index.js` itself requires (ws/lib/*.js), and outputFileTracingIncludes doesn't recover it
  // either. Likely specific to `ws`'s exports map having no "default" fallback condition (`pg`,
  // which traces fine, has one). Worked around at the Dockerfile level instead:
  // packages/dashboard/Dockerfile copies node_modules/ws into the standalone image explicitly
  // after the build, the same way this file's own tracer would have included it if it worked.
  serverExternalPackages: ['ws', '@sentry/node', '@sentry/server-runtime-injection'],
  // The docs website is static files in public/docs, and a folder has no page of its own.
  redirects: async () => [{ source: '/docs', destination: '/docs/index.html', permanent: false }],
  // Build workers as threads, not child processes. At the end of `next build` Next sends SIGINT
  // to each worker child (next/dist/lib/worker.js cleanupWorkers); in the ARC job container that
  // kill fails with EACCES and fails the build after it has compiled and generated every page.
  // Threads have no child to signal.
  experimental: {
    workerThreads: true,
    // For everything proxy.ts sees: forms (server actions, 1MB by default), login, a caption
    // recording (1MB). File uploads have their own route, /api/uploads, with its own limit.
    proxyClientMaxBodySize: '2mb',
  },
};

export default nextConfig;
