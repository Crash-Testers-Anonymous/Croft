.PHONY: docs dev dev-down up up-build down build lint typecheck db-generate db-push db-migrate logs ps clean

# Full stack with hot-reload overrides
dev:
	docker compose -f docker-compose.yml -f docker-compose.dev.yml up --build

dev-down:
	docker compose -f docker-compose.yml -f docker-compose.dev.yml down

# The docs website, on http://localhost:5173
docs:
	npm run docs

# The released images; CROFT_VERSION in .env picks a version
up:
	docker compose up -d --pull always

# The same stack, built from this checkout
up-build:
	docker compose up -d --build

down:
	docker compose down

build:
	npm run build

lint:
	npm run lint

typecheck:
	npm run typecheck

db-generate:
	npm run db:generate

# db-push and db-migrate need a live connection to postgres, which is only reachable on the
# compose network (postgres has no port published to the host — see docker-compose.yml) — so
# these run inside a throwaway `core` container instead of on the host. `--workdir` matters:
# migrate.ts/drizzle-kit resolve their './drizzle' migrations folder relative to cwd, and core's
# image WORKDIR is /repo, not /repo/packages/db.
db-push:
	docker compose -f docker-compose.yml -f docker-compose.dev.yml run --rm --build --workdir /repo/packages/db core npx drizzle-kit push

db-migrate:
	docker compose run --rm --workdir /repo/packages/db core node dist/migrate.js

logs:
	docker compose logs -f

ps:
	docker compose ps

clean:
	docker compose down -v
	rm -rf packages/*/dist packages/*/node_modules node_modules
