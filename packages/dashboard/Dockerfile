# Placeholder — replace once Phase 10 scaffolds the real Next.js app.
# Build from the repo root: docker build -f packages/dashboard/Dockerfile .
FROM node:22-alpine AS build
WORKDIR /repo
COPY package.json package-lock.json* ./
COPY packages/shared/package.json packages/shared/
COPY packages/dashboard/package.json packages/dashboard/
RUN npm ci --ignore-scripts
COPY . .
RUN npm run build --workspace @streamtool/shared

FROM node:22-alpine AS runtime
WORKDIR /repo
ENV NODE_ENV=production
EXPOSE 3000
CMD ["sh", "-c", "echo 'dashboard not yet scaffolded — see packages/dashboard/README.md' && exit 1"]
