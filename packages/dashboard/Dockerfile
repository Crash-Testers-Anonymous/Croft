# Build from the repo root: docker build -f packages/dashboard/Dockerfile .
FROM node:24-alpine AS build
WORKDIR /repo
RUN apk add --no-cache libc6-compat
COPY package.json package-lock.json* ./
COPY packages/shared/package.json packages/shared/
COPY packages/db/package.json packages/db/
COPY packages/dashboard/package.json packages/dashboard/
RUN npm ci --ignore-scripts
COPY . .
RUN npm run build --workspace @streamtool/shared \
 && npm run build --workspace @streamtool/db \
 && npm run build --workspace @streamtool/dashboard

FROM node:24-alpine AS runtime
WORKDIR /repo
RUN addgroup -g 1001 -S nodejs && adduser -S streamtool -u 1001
ENV NODE_ENV=production
EXPOSE 3000

# next build --output standalone produces a self-contained server with its own
# pruned node_modules — no need to copy the workspace-wide node_modules over.
COPY --from=build --chown=streamtool:nodejs /repo/packages/dashboard/.next/standalone ./
COPY --from=build --chown=streamtool:nodejs /repo/packages/dashboard/.next/static ./packages/dashboard/.next/static
COPY --from=build --chown=streamtool:nodejs /repo/packages/dashboard/public ./packages/dashboard/public

USER streamtool
# Pre-generate the session-restart nonce (packages/dashboard/lib/session-secret.ts) BEFORE node
# starts, not lazily on first read from inside the app: proxy.ts (middleware) is bundled
# separately from Route Handlers/Server Components even within one Next.js process, so two
# independent "create the file if it doesn't exist yet" races at request time can each briefly
# observe a just-created-but-not-yet-written file. Writing it here, synchronously, before either
# bundle ever runs, means both always find one complete, already-final file on their first read —
# no race window at all, rather than a race handled cleverly.
CMD ["sh", "-c", "head -c16 /dev/urandom | od -An -tx1 | tr -d ' \\n' > /tmp/streamtool-dashboard-session-nonce && exec node packages/dashboard/server.js"]
