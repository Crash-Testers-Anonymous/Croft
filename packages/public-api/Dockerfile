# Build from the repo root: docker build -f packages/public-api/Dockerfile .
#
# Deliberately does NOT depend on @streamtool/db — this is the one service meant to run on a
# separate, internet-facing host with no network path to Postgres/Redis at all (see Phase 14).
# It talks to core exclusively over its authenticated HTTP API.
FROM node:24-alpine AS build
WORKDIR /repo
RUN apk add --no-cache libc6-compat
COPY package.json package-lock.json* ./
COPY packages/shared/package.json packages/shared/
COPY packages/public-api/package.json packages/public-api/
RUN npm ci --ignore-scripts
COPY . .
RUN npm run build --workspace @streamtool/shared \
 && npm run build --workspace @streamtool/public-api
# Strip devDependencies (typescript, vitest, etc.) out of node_modules before
# it gets copied into the runtime image below — build already happened, they
# have no reason to ship.
RUN npm prune --omit=dev

FROM node:24-alpine AS runtime
WORKDIR /repo
RUN addgroup -g 1001 -S nodejs && adduser -S streamtool -u 1001
ENV NODE_ENV=production
EXPOSE 4008

COPY --from=build --chown=streamtool:nodejs /repo/node_modules ./node_modules
COPY --from=build --chown=streamtool:nodejs /repo/package.json ./
COPY --from=build --chown=streamtool:nodejs /repo/packages/shared ./packages/shared
COPY --from=build --chown=streamtool:nodejs /repo/packages/public-api/dist ./packages/public-api/dist
COPY --from=build --chown=streamtool:nodejs /repo/packages/public-api/package.json ./packages/public-api/

USER streamtool
HEALTHCHECK --interval=10s --timeout=5s --retries=5 --start-period=10s \
  CMD wget -qO- http://localhost:4008/health || exit 1
CMD ["node", "packages/public-api/dist/index.js"]
