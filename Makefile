build:
	pnpm install --frozen-lockfile
	pnpm build

check: typecheck test e2e

typecheck:
	pnpm typecheck

test:
	pnpm test

e2e:
	pnpm test:e2e

# Only this project's output; the pnpm store is shared between projects.
gc:
	rm -rf apps/*/dist apps/extension/web-ext-artifacts

.PHONY: build check typecheck test e2e gc
