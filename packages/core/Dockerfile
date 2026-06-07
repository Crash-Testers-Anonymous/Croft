# Build from the repo root: docker build -f packages/core/Dockerfile .
FROM node:24-alpine AS build
WORKDIR /repo
RUN apk add --no-cache libc6-compat
COPY package.json package-lock.json* ./
COPY packages/shared/package.json packages/shared/
COPY packages/db/package.json packages/db/
COPY packages/core/package.json packages/core/
RUN npm ci --ignore-scripts
COPY . .
RUN npm run build --workspace @streamtool/shared \
 && npm run build --workspace @streamtool/db \
 && npm run build --workspace @streamtool/core
# Strip devDependencies (typescript, vitest, etc.) out of node_modules before
# it gets copied into the runtime image below — build already happened, they
# have no reason to ship.
RUN npm prune --omit=dev

FROM node:24-alpine AS runtime
WORKDIR /repo
RUN addgroup -g 1001 -S nodejs && adduser -S streamtool -u 1001
ENV NODE_ENV=production
EXPOSE 4000

COPY --from=build --chown=streamtool:nodejs /repo/node_modules ./node_modules
COPY --from=build --chown=streamtool:nodejs /repo/package.json ./
COPY --from=build --chown=streamtool:nodejs /repo/packages/shared ./packages/shared
COPY --from=build --chown=streamtool:nodejs /repo/packages/db ./packages/db
COPY --from=build --chown=streamtool:nodejs /repo/packages/core/dist ./packages/core/dist
COPY --from=build --chown=streamtool:nodejs /repo/packages/core/package.json ./packages/core/

USER streamtool
CMD ["node", "packages/core/dist/index.js"]
