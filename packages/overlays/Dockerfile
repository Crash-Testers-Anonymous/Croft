# Build from the repo root: docker build -f packages/overlays/Dockerfile .
FROM node:26.15.1-alpine3.24 AS build
WORKDIR /repo
# libc6-compat is a virtual package provided by gcompat on Alpine 3.24.
ARG GCOMPAT_VERSION=1.1.0-r4
RUN apk add --no-cache "gcompat=${GCOMPAT_VERSION}"
COPY package.json package-lock.json* ./
COPY packages/shared/package.json packages/shared/
COPY packages/db/package.json packages/db/
COPY packages/overlays/package.json packages/overlays/
# Scope npm ci to only the workspaces this image needs. A bare `npm ci` would
# read the full package-lock.json (which reflects all 13 workspaces) and
# hoist deps for workspaces we never copied in — including packages/integrations'
# `midi` native addon, which then fails `npm prune --omit=dev` below since
# this image has no python3/make/g++/alsa toolchain (nor should it — this
# service doesn't use midi).
RUN npm ci --ignore-scripts --include-workspace-root --workspace @streamtool/shared --workspace @streamtool/db --workspace @streamtool/overlays
COPY . .
RUN npm run build --workspace @streamtool/shared \
 && npm run build --workspace @streamtool/db \
 && npm run build --workspace @streamtool/overlays
# Strip devDependencies (typescript, vitest, etc.) out of node_modules before
# it gets copied into the runtime image below — build already happened, they
# have no reason to ship. Must be scoped the same way as the npm ci above:
# `COPY . .` brings in every workspace's package.json (including
# packages/integrations'), so an unscoped `npm prune` recomputes the full
# monorepo dependency tree from disk and re-adds `midi` right back in,
# which then fails to rebuild its native addon (no python3/make/g++/alsa
# toolchain in this image, nor should there be — this service doesn't use midi).
# sentry is its command line tool: not used here, and not open source.
RUN npm prune --omit=dev --include-workspace-root --workspace @streamtool/shared --workspace @streamtool/db --workspace @streamtool/overlays \
 && rm -rf node_modules/sentry \
 && mkdir -p packages/overlays/node_modules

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
EXPOSE 4007

COPY --from=build --chown=streamtool:nodejs /repo/node_modules ./node_modules
COPY --from=build --chown=streamtool:nodejs /repo/package.json ./
COPY --from=build --chown=streamtool:nodejs /repo/packages/shared ./packages/shared
COPY --from=build --chown=streamtool:nodejs /repo/packages/db ./packages/db
COPY --from=build --chown=streamtool:nodejs /repo/packages/overlays/dist ./packages/overlays/dist
COPY --from=build --chown=streamtool:nodejs /repo/packages/overlays/node_modules ./packages/overlays/node_modules
COPY --from=build --chown=streamtool:nodejs /repo/packages/overlays/public ./packages/overlays/public
COPY --from=build --chown=streamtool:nodejs /repo/packages/overlays/user ./packages/overlays/user
COPY --from=build --chown=streamtool:nodejs /repo/packages/overlays/package.json ./packages/overlays/

# Pre-created + chowned before the clips-data named volume mounts over it — same fix
# packages/tts/Dockerfile already applies to its sfx/audio dirs. Without this, the volume's
# initial mountpoint is root-owned, and this container's own ensureClipsDir() mkdir call (running
# as the unprivileged `streamtool` user below) can't write into it, let alone the clip-upload
# route itself.
RUN mkdir -p /repo/packages/overlays/clips \
    && chown -R streamtool:nodejs /repo/packages/overlays/clips

# Numeric uid so Kubernetes runAsNonRoot can verify it without a passwd lookup.
USER 1001
CMD ["node", "packages/overlays/dist/index.js"]
