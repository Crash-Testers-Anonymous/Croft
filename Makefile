.PHONY: dev dev-down build lint typecheck db-generate db-push db-migrate logs ps clean

# Full stack with hot-reload overrides
dev:
	docker compose -f docker-compose.yml -f docker-compose.dev.yml up --build

dev-down:
	docker compose -f docker-compose.yml -f docker-compose.dev.yml down

# Production-shaped stack (no hot reload)
up:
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

db-push:
	npm run db:push

db-migrate:
	npm run db:migrate

logs:
	docker compose logs -f

ps:
	docker compose ps

clean:
	docker compose down -v
	rm -rf packages/*/dist packages/*/node_modules node_modules
