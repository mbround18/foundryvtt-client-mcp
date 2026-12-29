#!/bin/sh
# Builds the release files into dist/release. Needs VERSION; signs when the WEB_EXT_ variables are set.
# PAWS passes variables whose names look like credentials as secrets, so they stay out of logs and caches.
# The tools are exact versions, pnpm by its hash, so a build does not run whatever was published last.
set -eu
exec paws run --image node:lts-trixie \
  --setup 'npm install --global corepack@0.37.0 && corepack enable && corepack install --global pnpm@12.31.0+sha512.90cdfee8c65ef9820815252693b0ca14d16bb15283fb5729d82b37dc33c46f69a0dc2539c0cca8a7f737a5a1e20a351d630611ce0809504f824daa7e36f4b9d0' \
  --env VERSION --env WEB_EXT_API_KEY --env WEB_EXT_API_SECRET \
  --step 'pnpm install --frozen-lockfile' \
  --step 'node scripts/package.mjs' \
  --export dist/release=dist/release "$@"
