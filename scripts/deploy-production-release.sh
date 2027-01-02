#!/usr/bin/env bash
set -euo pipefail

if [[ "${1:-}" != "--approved-existing-custom-domain-deploy" ]]; then
  echo "Refusing production deploy without --approved-existing-custom-domain-deploy" >&2
  exit 2
fi

EXPECTED_SHA="${EXPECTED_RELEASE_SHA:-}"
if [[ ! "$EXPECTED_SHA" =~ ^[0-9a-f]{40}$ ]]; then
  echo "EXPECTED_RELEASE_SHA must be the approved 40-character commit" >&2
  exit 2
fi
if [[ "$(git rev-parse HEAD)" != "$EXPECTED_SHA" ]]; then
  echo "HEAD does not match EXPECTED_RELEASE_SHA" >&2
  exit 2
fi
if [[ -n "$(git status --porcelain)" ]]; then
  echo "Worktree must be clean" >&2
  exit 2
fi
if [[ -z "${CLOUDFLARE_API_TOKEN:-}" || -z "${CLOUDFLARE_ACCOUNT_ID:-}" || -z "${NEXT_PUBLIC_GOOGLE_PLACES_API_KEY:-}" ]]; then
  echo "Required deployment credentials are not present" >&2
  exit 2
fi

# Read live Cloudflare bindings and phase before choosing a config. Never let a
# routine release fall back to the old one-domain config after phase one starts.
RELEASE_CONFIG="$(node scripts/select-production-release-config.mjs)"

RELEASE_CONFIG="$RELEASE_CONFIG" node --input-type=module - <<'NODE'
import fs from 'node:fs';
import { validateProductionConfig } from './scripts/validate-production-release-config.mjs';
if (process.env.RELEASE_CONFIG === 'wrangler.weather-production-domain.toml') {
  validateProductionConfig(fs.readFileSync(process.env.RELEASE_CONFIG, 'utf8'));
}
NODE

npm run test:tier1-cities
npm run test:hono-page-renderer
npm run test:weather-edge
node --test tests/select-production-release-config.test.mjs tests/wetbulbwatch-cutover-config.test.mjs tests/wetbulbwatch-migration-edge.test.mjs
npm run build:hono-renderer-assets
if [[ "$RELEASE_CONFIG" != "wrangler.weather-production-domain.toml" ]]; then
  node scripts/prepare-wetbulbwatch-preview-assets.mjs
fi
RELEASE_CONFIG="$RELEASE_CONFIG" node - <<'NODE'
const fs = require('fs');
const dir = process.env.RELEASE_CONFIG === 'wrangler.weather-production-domain.toml' ? 'worker-assets' : 'worker-assets-wetbulbwatch';
const runtime = fs.readFileSync(dir + '/assets/app.js', 'utf8');
if (!runtime.includes('maps.googleapis.com/maps/api/js')) throw new Error('Google Places runtime is absent');
NODE

# The selected, reviewed config keeps all bindings already serving visitors.
./node_modules/.bin/wrangler deploy --config "$RELEASE_CONFIG"
