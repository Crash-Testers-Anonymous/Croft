# Build from the repo root: docker build -f packages/dashboard/Dockerfile .
FROM node:26.15.1-alpine3.24 AS build
WORKDIR /repo
# libc6-compat is a virtual package provided by gcompat on Alpine 3.24.
ARG GCOMPAT_VERSION=1.1.0-r4
RUN apk add --no-cache "gcompat=${GCOMPAT_VERSION}"
COPY package.json package-lock.json* ./
COPY packages/shared/package.json packages/shared/
COPY packages/db/package.json packages/db/
COPY packages/dashboard/package.json packages/dashboard/
RUN npm ci --ignore-scripts
COPY . .
# NEXT_PUBLIC_* vars are inlined into the client bundle at `next build` time, not read at
# container runtime — so Faro RUM config (packages/dashboard/components/faro-init.tsx) has to
# arrive as build ARGs, unlike every other service's plain runtime env vars. Pass via
# `docker compose build --build-arg` or a build.args block; unset ones simply compile to
# `undefined`, which faro-init.tsx already treats as disabled.
ARG NEXT_PUBLIC_FARO_ENABLED
ARG NEXT_PUBLIC_FARO_APP_NAME
ARG NEXT_PUBLIC_FARO_APP_VERSION
ARG NEXT_PUBLIC_FARO_ENVIRONMENT
ENV NEXT_PUBLIC_FARO_ENABLED=${NEXT_PUBLIC_FARO_ENABLED}
ENV NEXT_PUBLIC_FARO_APP_NAME=${NEXT_PUBLIC_FARO_APP_NAME}
ENV NEXT_PUBLIC_FARO_APP_VERSION=${NEXT_PUBLIC_FARO_APP_VERSION}
ENV NEXT_PUBLIC_FARO_ENVIRONMENT=${NEXT_PUBLIC_FARO_ENVIRONMENT}
# The docs website, served at /docs.
RUN DOCS_BASE=/docs/ npm run docs:build -- --outDir packages/dashboard/public/docs
RUN npm run build --workspace @streamtool/shared \
 && npm run build --workspace @streamtool/db \
 && npm run build --workspace @streamtool/dashboard

FROM node:26.15.1-alpine3.24 AS runtime
# Security fixes the node image does not carry yet (Trivy HIGH): busybox
# 1.37.0-r35 (CVE-2026-140044, CVE-2026-124747), OpenSSL 3.5.10 (CVE-2026-107494). Drop these
# pins once the base image ships these versions or later.
ARG BUSYBOX_VERSION=1.37.0-r35
ARG OPENSSL_VERSION=3.5.10-r0
# npm is not needed at runtime; dropping it removes its bundled dependencies
# (brace-expansion, undici) from the image and from the image scan.
RUN apk add --no-cache "busybox=${BUSYBOX_VERSION}" \
      "libcrypto3=${OPENSSL_VERSION}" "libssl3=${OPENSSL_VERSION}" \
    && rm -rf /usr/local/lib/node_modules/npm /usr/local/bin/npm /usr/local/bin/npx
WORKDIR /repo
RUN addgroup -g 1001 -S nodejs && adduser -S streamtool -u 1001
ENV NODE_ENV=production
# The release this is, set by .github/workflows/ci.yml; empty in an own build.
ARG CROFT_VERSION=
ENV CROFT_VERSION=${CROFT_VERSION}
EXPOSE 3000

# next build --output standalone produces a self-contained server with its own
# pruned node_modules — no need to copy the workspace-wide node_modules over.
COPY --from=build --chown=streamtool:nodejs /repo/packages/dashboard/.next/standalone ./
COPY --from=build --chown=streamtool:nodejs /repo/packages/dashboard/.next/static ./packages/dashboard/.next/static
COPY --from=build --chown=streamtool:nodejs /repo/packages/dashboard/public ./packages/dashboard/public
# `ws` (lib/core-ws-bridge.ts's server-side WS client to core, needed for the Overview page's
# live-updating "Recent activity" feed) is one of Next's own file-tracer's known gaps: it's a
# serverExternalPackage (next.config.ts) so Next correctly leaves it as a native `require` rather
# than bundling it, but the tracer that decides what `output: 'standalone'` copies into this
# image doesn't record `ws/index.js` itself (only the files IT requires) — see next.config.ts's
# own doc comment for the full explanation and why outputFileTracingIncludes didn't recover it
# either. Copying the whole package from the root workspace node_modules directly is the reliable
# fix: `ws` has no native bindings and no transitive runtime deps beyond what's already vendored
# in its own lib/ (confirmed via `npm ls ws`), so this one directory is genuinely everything it
# needs.
COPY --from=build --chown=streamtool:nodejs /repo/node_modules/ws ./node_modules/ws


# Numeric uid so Kubernetes runAsNonRoot can verify it without a passwd lookup.
USER 1001
# Pre-generate the session-restart nonce (packages/dashboard/lib/session-secret.ts) BEFORE node
# starts, not lazily on first read from inside the app: proxy.ts (middleware) is bundled
# separately from Route Handlers/Server Components even within one Next.js process, so two
# independent "create the file if it doesn't exist yet" races at request time can each briefly
# observe a just-created-but-not-yet-written file. Writing it here, synchronously, before either
# bundle ever runs, means both always find one complete, already-final file on their first read —
# no race window at all, rather than a race handled cleverly.
CMD ["sh", "-c", "head -c16 /dev/urandom | od -An -tx1 | tr -d ' \\n' > /tmp/streamtool-dashboard-session-nonce && exec node packages/dashboard/server.js"]
