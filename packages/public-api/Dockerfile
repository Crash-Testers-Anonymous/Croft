# Build from the repo root: docker build -f packages/public-api/Dockerfile .
#
# Deliberately does NOT depend on @streamtool/db — this is the one service meant to run on a
# separate, internet-facing host with no network path to Postgres/Redis at all (see Phase 14).
# It talks to core exclusively over its authenticated HTTP API.
FROM node:26.15.1-alpine3.24 AS build
WORKDIR /repo
# libc6-compat is a virtual package provided by gcompat on Alpine 3.24.
ARG GCOMPAT_VERSION=1.1.0-r4
RUN apk add --no-cache "gcompat=${GCOMPAT_VERSION}"
COPY package.json package-lock.json* ./
COPY packages/shared/package.json packages/shared/
COPY packages/public-api/package.json packages/public-api/
# Scope npm ci to only the workspaces this image needs. A bare `npm ci` would
# read the full package-lock.json (which reflects all 13 workspaces) and
# hoist deps for workspaces we never copied in — including packages/integrations'
# `midi` native addon, which then fails `npm prune --omit=dev` below since
# this image has no python3/make/g++/alsa toolchain (nor should it — this
# service doesn't use midi).
RUN npm ci --ignore-scripts --include-workspace-root --workspace @streamtool/shared --workspace @streamtool/public-api
COPY . .
RUN npm run build --workspace @streamtool/shared \
 && npm run build --workspace @streamtool/public-api
# Strip devDependencies (typescript, vitest, etc.) out of node_modules before
# it gets copied into the runtime image below — build already happened, they
# have no reason to ship. Must be scoped the same way as the npm ci above:
# `COPY . .` brings in every workspace's package.json (including
# packages/integrations'), so an unscoped `npm prune` recomputes the full
# monorepo dependency tree from disk and re-adds `midi` right back in,
# which then fails to rebuild its native addon (no python3/make/g++/alsa
# toolchain in this image, nor should there be — this service doesn't use midi).
# sentry is its command line tool: not used here, and not open source.
RUN npm prune --omit=dev --include-workspace-root --workspace @streamtool/shared --workspace @streamtool/public-api \
 && rm -rf node_modules/sentry \
 && mkdir -p packages/public-api/node_modules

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
EXPOSE 4008

COPY --from=build --chown=streamtool:nodejs /repo/node_modules ./node_modules
COPY --from=build --chown=streamtool:nodejs /repo/package.json ./
COPY --from=build --chown=streamtool:nodejs /repo/packages/shared ./packages/shared
COPY --from=build --chown=streamtool:nodejs /repo/packages/public-api/dist ./packages/public-api/dist
COPY --from=build --chown=streamtool:nodejs /repo/packages/public-api/node_modules ./packages/public-api/node_modules
COPY --from=build --chown=streamtool:nodejs /repo/packages/public-api/package.json ./packages/public-api/

# Numeric uid so Kubernetes runAsNonRoot can verify it without a passwd lookup.
USER 1001
HEALTHCHECK --interval=10s --timeout=5s --retries=5 --start-period=10s \
  CMD ["wget", "-qO-", "http://localhost:4008/health"]
CMD ["node", "packages/public-api/dist/index.js"]
