# Build from the repo root: docker build -f packages/integrations/Dockerfile .
FROM node:26.15.1-alpine3.24 AS build
WORKDIR /repo
# libc6-compat is a virtual package provided by gcompat on Alpine 3.24.
ARG GCOMPAT_VERSION=1.1.0-r4
RUN apk add --no-cache "gcompat=${GCOMPAT_VERSION}"
COPY package.json package-lock.json* ./
COPY packages/shared/package.json packages/shared/
COPY packages/db/package.json packages/db/
COPY packages/integrations/package.json packages/integrations/
RUN npm ci --ignore-scripts
COPY . .
RUN npm run build --workspace @streamtool/shared \
 && npm run build --workspace @streamtool/db \
 && npm run build --workspace @streamtool/integrations
# Strip devDependencies (typescript, vitest, etc.) out of node_modules before
# it gets copied into the runtime image below — build already happened, they
# have no reason to ship.
# sentry is its command line tool: not used here, and not open source.
RUN npm prune --omit=dev \
 && rm -rf node_modules/sentry \
 && mkdir -p packages/integrations/node_modules
# @julusian/midi has a prebuilt addon for Alpine on Intel/AMD, not on ARM: there it is compiled here.
# The compiler stays in this stage.
ARG TARGETARCH
ARG PYTHON3_VERSION=3.14.11-r0
ARG MAKE_VERSION=4.4.1-r4
ARG GXX_VERSION=15.2.0-r5
ARG ALSA_LIB_DEV_VERSION=1.2.15.3-r0
ARG LINUX_HEADERS_VERSION=7.0.0-r1
RUN if [ "$TARGETARCH" = arm64 ]; then \
      apk add --no-cache "python3=${PYTHON3_VERSION}" "make=${MAKE_VERSION}" "g++=${GXX_VERSION}" \
        "alsa-lib-dev=${ALSA_LIB_DEV_VERSION}" "linux-headers=${LINUX_HEADERS_VERSION}" \
      && node /usr/local/lib/node_modules/npm/node_modules/node-gyp/bin/node-gyp.js rebuild \
           --directory node_modules/@julusian/midi \
      && find node_modules/@julusian/midi/build -type f ! -path '*/build/Release/midi.node' -delete; \
    fi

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
# alsa-lib: @julusian/midi ships a prebuilt native binary (no compiler
# needed at build time), but that binary still dynamically links against
# libasound.so.2 at runtime — confirmed via a real container run, which
# fails with ERR_DLOPEN_FAILED without this. Do not remove.
ARG ALSA_LIB_VERSION=1.2.15.3-r0
RUN apk add --no-cache "alsa-lib=${ALSA_LIB_VERSION}" \
 && addgroup -g 1001 -S nodejs && adduser -S streamtool -u 1001
ENV NODE_ENV=production
EXPOSE 4004

COPY --from=build --chown=streamtool:nodejs /repo/node_modules ./node_modules
COPY --from=build --chown=streamtool:nodejs /repo/package.json ./
COPY --from=build --chown=streamtool:nodejs /repo/packages/shared ./packages/shared
COPY --from=build --chown=streamtool:nodejs /repo/packages/db ./packages/db
COPY --from=build --chown=streamtool:nodejs /repo/packages/integrations/dist ./packages/integrations/dist
COPY --from=build --chown=streamtool:nodejs /repo/packages/integrations/node_modules ./packages/integrations/node_modules
COPY --from=build --chown=streamtool:nodejs /repo/packages/integrations/package.json ./packages/integrations/

# A missing native addon only shows when somebody uses MIDI: find out now.
RUN node -e "import('@julusian/midi')"

# Numeric uid so Kubernetes runAsNonRoot can verify it without a passwd lookup.
USER 1001
CMD ["node", "packages/integrations/dist/index.js"]
