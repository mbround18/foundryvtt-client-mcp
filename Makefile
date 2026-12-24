build:
	pnpm install --frozen-lockfile
	pnpm build

check: test e2e lint

# After e2e, which builds the extension it checks.
lint: | e2e
	pnpm lint

test:
	pnpm test

e2e:
	pnpm test:e2e

# The same checks as CI, in containers.
ci:
	paws ci --toolchain node
	scripts/e2e-in-container.sh

# Only this project's output; the pnpm store is shared between projects.
gc:
	rm -rf dist apps/*/dist

.PHONY: build check lint test e2e ci gc
