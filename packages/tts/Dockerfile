# Build from the repo root: docker build -f packages/tts/Dockerfile .
FROM node:24-alpine AS build
WORKDIR /repo
RUN apk add --no-cache libc6-compat
COPY package.json package-lock.json* ./
COPY packages/shared/package.json packages/shared/
COPY packages/db/package.json packages/db/
COPY packages/tts/package.json packages/tts/
RUN npm ci --ignore-scripts
COPY . .
RUN npm run build --workspace @streamtool/shared \
 && npm run build --workspace @streamtool/db \
 && npm run build --workspace @streamtool/tts

# Runtime needs piper's prebuilt binary (glibc) and yt-dlp/ffmpeg (Python +
# a real interpreter) — alpine/musl makes both fights not worth having, so
# this service is the one deliberate exception to the alpine convention the
# other services use.
FROM node:24-bookworm-slim AS runtime
WORKDIR /repo
ARG PIPER_VERSION=2023.11.14-2
ARG PIPER_VOICE=en_US-lessac-medium

RUN apt-get update && apt-get install -y --no-install-recommends \
      curl ca-certificates tar ffmpeg python3 python3-pip \
    && pip3 install --no-cache-dir --break-system-packages yt-dlp \
    && curl -fL -o /tmp/piper.tar.gz \
      "https://github.com/rhasspy/piper/releases/download/${PIPER_VERSION}/piper_linux_x86_64.tar.gz" \
    && tar -xzf /tmp/piper.tar.gz -C /opt \
    && ln -s /opt/piper/piper /usr/local/bin/piper \
    && mkdir -p /opt/piper/voices \
    && curl -fL -o "/opt/piper/voices/${PIPER_VOICE}.onnx" \
      "https://huggingface.co/rhasspy/piper-voices/resolve/main/en/en_US/lessac/medium/${PIPER_VOICE}.onnx" \
    && curl -fL -o "/opt/piper/voices/${PIPER_VOICE}.onnx.json" \
      "https://huggingface.co/rhasspy/piper-voices/resolve/main/en/en_US/lessac/medium/${PIPER_VOICE}.onnx.json" \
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
COPY --from=build --chown=streamtool:nodejs /repo/packages/tts/package.json ./packages/tts/

RUN mkdir -p /repo/packages/tts/sfx /repo/packages/tts/audio \
    && chown -R streamtool:nodejs /repo/packages/tts/sfx /repo/packages/tts/audio

USER streamtool
CMD ["node", "packages/tts/dist/index.js"]
