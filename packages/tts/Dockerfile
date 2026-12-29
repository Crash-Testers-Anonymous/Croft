# Build from the repo root: docker build -f packages/tts/Dockerfile .
FROM node:26.15.1-alpine3.24 AS build
WORKDIR /repo
# libc6-compat is a virtual package provided by gcompat on Alpine 3.24.
ARG GCOMPAT_VERSION=1.1.0-r4
RUN apk add --no-cache "gcompat=${GCOMPAT_VERSION}"
COPY package.json package-lock.json* ./
COPY packages/shared/package.json packages/shared/
COPY packages/db/package.json packages/db/
COPY packages/tts/package.json packages/tts/
# Scope npm ci to only the workspaces this image needs. A bare `npm ci` would
# read the full package-lock.json (which reflects all 13 workspaces) and
# hoist deps for workspaces we never copied in — including packages/integrations'
# `midi` native addon, which then fails `npm prune --omit=dev` below since
# this image has no python3/make/g++/alsa toolchain (nor should it — this
# service doesn't use midi).
RUN npm ci --ignore-scripts --include-workspace-root --workspace @streamtool/shared --workspace @streamtool/db --workspace @streamtool/tts
COPY . .
RUN npm run build --workspace @streamtool/shared \
 && npm run build --workspace @streamtool/db \
 && npm run build --workspace @streamtool/tts
# Strip devDependencies (typescript, vitest, etc.) out of node_modules before
# it gets copied into the runtime image below — build already happened, they
# have no reason to ship. Must be scoped the same way as the npm ci above:
# `COPY . .` brings in every workspace's package.json (including
# packages/integrations'), so an unscoped `npm prune` recomputes the full
# monorepo dependency tree from disk and re-adds `midi` right back in,
# which then fails to rebuild its native addon (no python3/make/g++/alsa
# toolchain in this image, nor should there be — this service doesn't use midi).
# sentry is its command line tool: not used here, and not open source.
RUN npm prune --omit=dev --include-workspace-root --workspace @streamtool/shared --workspace @streamtool/db --workspace @streamtool/tts \
 && rm -rf node_modules/sentry \
 && mkdir -p packages/tts/node_modules

# Runtime needs piper's prebuilt binary (glibc) and yt-dlp/ffmpeg (Python +
# a real interpreter) — alpine/musl makes both fights not worth having, so
# this service is the one deliberate exception to the alpine convention the
# other services use.
FROM node:26.15.1-trixie-slim AS runtime
# npm is not needed at runtime; dropping it removes its bundled dependencies
# (brace-expansion, undici) from the image and from the image scan.
RUN rm -rf /usr/local/lib/node_modules/npm /usr/local/bin/npm /usr/local/bin/npx
WORKDIR /repo
SHELL ["/bin/bash", "-o", "pipefail", "-c"]
ARG PIPER_VERSION=2023.11.14-2
ARG PIPER_VOICE=en_US-lessac-medium
# Pinned so every rebuild produces the same image instead of silently
# picking up yt-dlp's latest release — bump deliberately, not by accident.
# YouTube extraction changes frequently and breaks old yt-dlp releases
# silently (playback just fails), so this pin needs periodic refreshing —
# check https://pypi.org/project/yt-dlp/ for the current stable release.
ARG YTDLP_VERSION=2026.8.19

# Hashes captured from a verified download of the exact pinned versions
# above (2026-08-04, ARM 2026-12-29) — bump these alongside PIPER_VERSION/PIPER_VOICE, never
# independently of them.
ARG PIPER_AMD64_SHA256=a50cb45f355b7af1f6d758c1b360717877ba0a398cc8cbe6d2a7a3a26e225992
ARG PIPER_ARM64_SHA256=fea0fd2d87c54dbc7078d0f878289f404bd4d6eea6e7444a77835d1537ab88eb
ARG PIPER_VOICE_ONNX_SHA256=5efe09e69902187827af646e1a6e9d269dee769f9877d17b16b1b46eeaaf019f
ARG PIPER_VOICE_CONFIG_SHA256=efe19c417bed055f2d69908248c6ba650fa135bc868b0e6abb3da181dab690a0

# Debian trixie package pins (bump with the base image).
ARG CURL_VERSION=8.14.1-2+deb13u7
ARG WGET_VERSION=1.25.0-2
ARG CA_CERTIFICATES_VERSION=20250419+deb13u1
ARG TAR_VERSION=1.35+dfsg-3.1
ARG FFMPEG_VERSION=7:7.1.6-0+deb13u1
ARG PYTHON3_VERSION=3.13.5-1
# Security updates the node image does not carry yet (Trivy HIGH): glibc
# (CVE-2026-136270), zstd (CVE-2026-124851). Drop once the base image has them.
ARG GLIBC_VERSION=2.41-12+deb13u6
ARG ZSTD_VERSION=1.5.7+dfsg-1+deb13u1

# Set by Docker: the processor this image is for.
ARG TARGETARCH
RUN case "$TARGETARCH" in \
      amd64) piper=x86_64 sha=$PIPER_AMD64_SHA256 ;; \
      arm64) piper=aarch64 sha=$PIPER_ARM64_SHA256 ;; \
      *) echo "no piper for $TARGETARCH"; exit 1 ;; \
    esac \
    && apt-get update && apt-get install -y --no-install-recommends \
      "curl=${CURL_VERSION}" "wget=${WGET_VERSION}" "ca-certificates=${CA_CERTIFICATES_VERSION}" \
      "tar=${TAR_VERSION}" "ffmpeg=${FFMPEG_VERSION}" \
      "libc6=${GLIBC_VERSION}" "libc-bin=${GLIBC_VERSION}" "libzstd1=${ZSTD_VERSION}" \
      "python3=${PYTHON3_VERSION}" "python3-venv=${PYTHON3_VERSION}" \
    && python3 -m venv /opt/yt-dlp-venv \
    && /opt/yt-dlp-venv/bin/pip install --no-cache-dir "yt-dlp==${YTDLP_VERSION}" \
    && ln -s /opt/yt-dlp-venv/bin/yt-dlp /usr/local/bin/yt-dlp \
    && curl -fL --retry 3 -o /tmp/piper.tar.gz \
      "https://github.com/rhasspy/piper/releases/download/${PIPER_VERSION}/piper_linux_${piper}.tar.gz" \
    && echo "${sha}  /tmp/piper.tar.gz" | sha256sum -c - \
    && tar -xzf /tmp/piper.tar.gz -C /opt \
    && ln -s /opt/piper/piper /usr/local/bin/piper \
    && mkdir -p /opt/piper/voices \
    && curl -fL --retry 3 -o "/opt/piper/voices/${PIPER_VOICE}.onnx" \
      "https://huggingface.co/rhasspy/piper-voices/resolve/main/en/en_US/lessac/medium/${PIPER_VOICE}.onnx" \
    && echo "${PIPER_VOICE_ONNX_SHA256}  /opt/piper/voices/${PIPER_VOICE}.onnx" | sha256sum -c - \
    && curl -fL --retry 3 -o "/opt/piper/voices/${PIPER_VOICE}.onnx.json" \
      "https://huggingface.co/rhasspy/piper-voices/resolve/main/en/en_US/lessac/medium/${PIPER_VOICE}.onnx.json" \
    && echo "${PIPER_VOICE_CONFIG_SHA256}  /opt/piper/voices/${PIPER_VOICE}.onnx.json" | sha256sum -c - \
    && rm -rf /tmp/piper.tar.gz /var/lib/apt/lists/* \
    && groupadd -g 1001 nodejs && useradd -u 1001 -g nodejs -s /bin/false streamtool

ENV NODE_ENV=production
ENV PIPER_MODEL=/opt/piper/voices/en_US-lessac-medium.onnx
ENV PIPER_VOICES_DIR=/opt/piper/voices
EXPOSE 4005

COPY --from=build --chown=streamtool:nodejs /repo/node_modules ./node_modules
COPY --from=build --chown=streamtool:nodejs /repo/package.json ./
COPY --from=build --chown=streamtool:nodejs /repo/packages/shared ./packages/shared
COPY --from=build --chown=streamtool:nodejs /repo/packages/db ./packages/db
COPY --from=build --chown=streamtool:nodejs /repo/packages/tts/dist ./packages/tts/dist
COPY --from=build --chown=streamtool:nodejs /repo/packages/tts/node_modules ./packages/tts/node_modules
COPY --from=build --chown=streamtool:nodejs /repo/packages/tts/package.json ./packages/tts/

RUN mkdir -p /repo/packages/tts/sfx /repo/packages/tts/audio \
    && chown -R streamtool:nodejs /repo/packages/tts/sfx /repo/packages/tts/audio

# Numeric uid so Kubernetes runAsNonRoot can verify it without a passwd lookup.
USER 1001
CMD ["node", "packages/tts/dist/index.js"]
