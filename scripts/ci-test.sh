#!/usr/bin/env bash
# CI test command, run by container-ci's test job (see .github/workflows/ci.yml) inside the
# mcr.microsoft.com/playwright image, after `npm ci`. Postgres and Valkey run as sidecars in the
# same pod, so both are on localhost.
#
#   build -> drizzle drift check -> unit tests + coverage (coverage/lcov.info)
#   -> dashboard typecheck -> npm audit gate -> start core + dashboard -> Playwright e2e
#
# Every stage is a real gate: any failure fails the job.
set -euo pipefail

step() { printf '\n==> %s\n' "$*"; }

step 'generate database migrations (must be a no-op)'
npm run db:generate
if [ -n "$(git status --porcelain -- packages/db/drizzle)" ]; then
  echo '::error::packages/db/src/schema.ts and packages/db/drizzle/ disagree; run npm run db:generate and commit the migration'
  git status --porcelain -- packages/db/drizzle
  exit 1
fi

step 'build'
npm run build

step 'unit tests with coverage'
# the Postgres sidecar, for the tests that need real SQL (they make their own database)
TEST_DATABASE_URL=postgres://e2e:e2e@localhost:5432/e2e npm run test:coverage

step 'typecheck packages/dashboard'
# The dashboard is outside the root tsconfig's project references (it has its own Next.js
# tsconfig), so the root `tsc --noEmit` never covers it.
(cd packages/dashboard && npx --no-install tsc --noEmit)
echo 'dashboard typecheck passed'

step 'npm audit (production dependencies, high and above)'
npm audit --audit-level=high --omit=dev

step 'e2e: start core and dashboard'
export NODE_ENV=production
export DATABASE_URL=postgres://e2e:e2e@localhost:5432/e2e
export REDIS_URL=redis://localhost:6379
export CORE_URL=http://localhost:4000
export E2E_BASE_URL=http://localhost:3000
# bcrypt's minimum cost: same code path, fast enough for a throwaway account.
export BCRYPT_COST=4
# Fresh random values every run, for a database that never outlives the job.
rand() { node -e "process.stdout.write(require('node:crypto').randomBytes(32).toString('hex'))"; }
SECRETS_KEY=$(rand)
SERVICE_TOKEN=$(rand)
CORE_WS_TOKEN=$(rand)
DASHBOARD_SESSION_SECRET=$(rand)
export SECRETS_KEY SERVICE_TOKEN CORE_WS_TOKEN DASHBOARD_SESSION_SECRET
# The Playwright image ships its browsers here.
if [ -d /ms-playwright ]; then export PLAYWRIGHT_BROWSERS_PATH=/ms-playwright; fi

logs=$(mktemp -d)
trap 'kill $(jobs -p) 2>/dev/null || true' EXIT
dump_logs() {
  echo '--- core.log ---'
  cat "$logs/core.log" || true
  echo '--- dashboard.log ---'
  cat "$logs/dashboard.log" || true
}

# wait_for <what> <seconds> <node expression that exits 0 when ready>
wait_for() {
  local what=$1 secs=$2 probe=$3 i
  for i in $(seq 1 "$secs"); do
    if node -e "$probe" 2>/dev/null; then
      echo "$what ready after ${i}s"
      return 0
    fi
    sleep 1
  done
  echo "::error::$what not ready after ${secs}s"
  dump_logs
  return 1
}
tcp() { echo "const s=require('node:net').connect($1,'127.0.0.1',()=>process.exit(0));s.on('error',()=>process.exit(1))"; }
http200() { echo "require('node:http').get('$1',r=>process.exit(r.statusCode===200?0:1)).on('error',()=>process.exit(1))"; }

wait_for postgres 60 "$(tcp 5432)"
wait_for valkey 60 "$(tcp 6379)"

# core applies its migrations on boot.
PORT=4000 node packages/core/dist/index.js >"$logs/core.log" 2>&1 &
wait_for core 90 "$(http200 http://localhost:4000/ready)"

(cd packages/dashboard && exec npx --no-install next start -p 3000) >"$logs/dashboard.log" 2>&1 &
wait_for dashboard 90 "$(http200 http://localhost:3000/api/health)"

step 'e2e: playwright'
if ! npx --no-install playwright test; then
  dump_logs
  exit 1
fi
