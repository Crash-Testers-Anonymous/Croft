# Build from the repo root: docker build -f packages/kick/Dockerfile .
FROM node:24-alpine AS build
WORKDIR /repo
RUN apk add --no-cache libc6-compat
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
RUN npm prune --omit=dev --include-workspace-root --workspace @streamtool/shared --workspace @streamtool/db --workspace @streamtool/kick
RUN mkdir -p packages/kick/node_modules

FROM node:24-alpine AS runtime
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

USER streamtool
CMD ["node", "packages/kick/dist/index.js"]
