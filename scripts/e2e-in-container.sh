#!/bin/sh
# Runs the Firefox end-to-end test in a clean container, the same way locally and in CI.
# The tools are exact versions, pnpm by its hash, so a build does not run whatever was published last.
set -eu
exec paws run --image node:lts-trixie --apt firefox-esr \
  --setup 'npm install --global corepack@0.37.0 && corepack enable && corepack install --global pnpm@12.31.0+sha512.90cdfee8c65ef9820815252693b0ca14d16bb15283fb5729d82b37dc33c46f69a0dc2539c0cca8a7f737a5a1e20a351d630611ce0809504f824daa7e36f4b9d0' \
  --step 'pnpm install --frozen-lockfile' \
  --step 'pnpm test:e2e' "$@"
