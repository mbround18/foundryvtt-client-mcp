#!/bin/sh
# Builds the release files into dist/release. Needs VERSION; signs when the WEB_EXT_ variables are set.
# PAWS passes variables whose names look like credentials as secrets, so they stay out of logs and caches.
set -eu
exec paws run --image node:lts-trixie \
  --setup 'npm install --global corepack@latest && corepack enable' \
  --env VERSION --env WEB_EXT_API_KEY --env WEB_EXT_API_SECRET \
  --step 'pnpm install --frozen-lockfile' \
  --step 'node scripts/package.mjs' \
  --export dist/release=dist/release "$@"
