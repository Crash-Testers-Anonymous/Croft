# Build from the repo root: docker build -f packages/kick/Dockerfile .
FROM node:26.15.1-alpine3.24 AS build
WORKDIR /repo
# libc6-compat is a virtual package provided by gcompat on Alpine 3.24.
ARG GCOMPAT_VERSION=1.1.0-r4
RUN apk add --no-cache "gcompat=${GCOMPAT_VERSION}"
COPY package.json package-lock.json* ./
COPY packages/shared/package.json packages/shared/
COPY packages/db/package.json packages/db/
COPY packages/kick/package.json packages/kick/
# Scope npm ci to only the workspaces this image needs — see packages/twitch/Dockerfile's own
# comment for why an unscoped `npm ci`/`npm prune` would drag in packages/integrations' native
# `midi` addon and fail to rebuild it (no python3/make/g++/alsa toolchain here, nor should there be).
RUN npm ci --ignore-scripts --include-workspace-root --workspace @streamtool/shared --workspace @streamtool/db --workspace @streamtool/kick
COPY . .
RUN npm run build --workspace @streamtool/shared \
 && npm run build --workspace @streamtool/db \
 && npm run build --workspace @streamtool/kick
# sentry is its command line tool: not used here, and not open source.
RUN npm prune --omit=dev --include-workspace-root --workspace @streamtool/shared --workspace @streamtool/db --workspace @streamtool/kick \
 && rm -rf node_modules/sentry \
 && mkdir -p packages/kick/node_modules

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
EXPOSE 4009

COPY --from=build --chown=streamtool:nodejs /repo/node_modules ./node_modules
COPY --from=build --chown=streamtool:nodejs /repo/package.json ./
COPY --from=build --chown=streamtool:nodejs /repo/packages/shared ./packages/shared
COPY --from=build --chown=streamtool:nodejs /repo/packages/db ./packages/db
COPY --from=build --chown=streamtool:nodejs /repo/packages/kick/dist ./packages/kick/dist
COPY --from=build --chown=streamtool:nodejs /repo/packages/kick/node_modules ./packages/kick/node_modules
COPY --from=build --chown=streamtool:nodejs /repo/packages/kick/package.json ./packages/kick/

# Numeric uid so Kubernetes runAsNonRoot can verify it without a passwd lookup.
USER 1001
CMD ["node", "packages/kick/dist/index.js"]
