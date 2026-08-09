# Build from the repo root: docker build -f packages/integrations/Dockerfile .
FROM node:24-alpine AS build
WORKDIR /repo
RUN apk add --no-cache libc6-compat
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
RUN npm prune --omit=dev
RUN mkdir -p packages/integrations/node_modules

FROM node:24-alpine AS runtime
WORKDIR /repo
# alsa-lib: @julusian/midi ships a prebuilt native binary (no compiler
# needed at build time), but that binary still dynamically links against
# libasound.so.2 at runtime — confirmed via a real container run, which
# fails with ERR_DLOPEN_FAILED without this. Do not remove.
RUN apk add --no-cache alsa-lib
RUN addgroup -g 1001 -S nodejs && adduser -S streamtool -u 1001
ENV NODE_ENV=production
EXPOSE 4004

COPY --from=build --chown=streamtool:nodejs /repo/node_modules ./node_modules
COPY --from=build --chown=streamtool:nodejs /repo/package.json ./
COPY --from=build --chown=streamtool:nodejs /repo/packages/shared ./packages/shared
COPY --from=build --chown=streamtool:nodejs /repo/packages/db ./packages/db
COPY --from=build --chown=streamtool:nodejs /repo/packages/integrations/dist ./packages/integrations/dist
COPY --from=build --chown=streamtool:nodejs /repo/packages/integrations/node_modules ./packages/integrations/node_modules
COPY --from=build --chown=streamtool:nodejs /repo/packages/integrations/package.json ./packages/integrations/

USER streamtool
CMD ["node", "packages/integrations/dist/index.js"]
