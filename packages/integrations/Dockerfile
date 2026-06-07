# Build from the repo root: docker build -f packages/integrations/Dockerfile .
FROM node:24-alpine AS build
WORKDIR /repo
# libc6-compat is the usual Alpine/glibc shim; the rest (python3/make/g++,
# alsa-lib-dev) are only here because the `midi` dependency has a native
# addon (node-gyp) that links against ALSA — everything else in this
# service is pure JS.
RUN apk add --no-cache libc6-compat python3 make g++ alsa-lib-dev
COPY package.json package-lock.json* ./
COPY packages/shared/package.json packages/shared/
COPY packages/db/package.json packages/db/
COPY packages/integrations/package.json packages/integrations/
RUN npm ci --ignore-scripts
# `midi`'s native addon needs its install script (blocked by
# --ignore-scripts above, same as every other workspace) to actually
# compile — rebuild just that one package explicitly.
RUN npm rebuild midi
COPY . .
RUN npm run build --workspace @streamtool/shared \
 && npm run build --workspace @streamtool/db \
 && npm run build --workspace @streamtool/integrations
# Strip devDependencies (typescript, vitest, etc.) out of node_modules before
# it gets copied into the runtime image below — build already happened, they
# have no reason to ship. midi is a regular dependency so its compiled
# native addon survives the prune.
RUN npm prune --omit=dev

FROM node:24-alpine AS runtime
WORKDIR /repo
# alsa-lib (not -dev) is the runtime half of the midi addon's ALSA link.
RUN apk add --no-cache alsa-lib
RUN addgroup -g 1001 -S nodejs && adduser -S streamtool -u 1001
ENV NODE_ENV=production
EXPOSE 4004

COPY --from=build --chown=streamtool:nodejs /repo/node_modules ./node_modules
COPY --from=build --chown=streamtool:nodejs /repo/package.json ./
COPY --from=build --chown=streamtool:nodejs /repo/packages/shared ./packages/shared
COPY --from=build --chown=streamtool:nodejs /repo/packages/db ./packages/db
COPY --from=build --chown=streamtool:nodejs /repo/packages/integrations/dist ./packages/integrations/dist
COPY --from=build --chown=streamtool:nodejs /repo/packages/integrations/package.json ./packages/integrations/

USER streamtool
CMD ["node", "packages/integrations/dist/index.js"]
