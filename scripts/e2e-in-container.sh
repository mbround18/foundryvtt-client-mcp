#!/bin/sh
# Runs the Firefox end-to-end test in a clean container, the same way locally and in CI.
set -eu
exec paws run --image node:lts-trixie --apt firefox-esr \
  --setup 'npm install --global corepack@latest && corepack enable' \
  --step 'pnpm install --frozen-lockfile' \
  --step 'pnpm test:e2e' "$@"
