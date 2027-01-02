import assert from 'node:assert/strict';
import test from 'node:test';
import { selectProductionReleaseConfig } from '../scripts/select-production-release-config.mjs';

const old = [
  { hostname: 'www.wetbulb35.com', service: 'wetbulb35-weather-production', enabled: true },
  { hostname: 'wetbulb35.com', service: 'wetbulb35-apex-redirect', enabled: true },
];
const fresh = [
  { hostname: 'www.wetbulbwatch.com', service: 'wetbulb35-weather-production', enabled: true },
  { hostname: 'wetbulbwatch.com', service: 'wetbulb35-weather-production', enabled: true },
];
const settings = phase => ({ bindings: [
  { name: 'CANONICAL_ORIGIN', type: 'plain_text', text: 'https://www.wetbulbwatch.com' },
  { name: 'MIGRATION_PHASE', type: 'plain_text', text: phase },
] });

test('routine release selects the live three-domain phase without dropping new hosts', () => {
  assert.equal(selectProductionReleaseConfig(old, { bindings: [{ name: 'CANONICAL_ORIGIN', type: 'plain_text', text: 'https://www.wetbulb35.com' }] }), 'wrangler.weather-production-domain.toml');
  assert.equal(selectProductionReleaseConfig([...old, ...fresh], settings('prepare')), 'wrangler.weather-wetbulbwatch-prepare.toml');
  assert.equal(selectProductionReleaseConfig([...old, ...fresh], settings('indexed')), 'wrangler.weather-wetbulbwatch-indexed.toml');
  const redirect = [...fresh, old[0], { ...old[1], service: 'wetbulb35-weather-production' }];
  assert.equal(selectProductionReleaseConfig(redirect, settings('redirect')), 'wrangler.weather-wetbulbwatch-cutover.toml');
});

test('routine release fails closed on unknown phase, partial binding or old-apex mismatch', () => {
  for (const input of [
    [[...old, fresh[0]], settings('prepare')],
    [[...old, ...fresh], settings('redirect')],
    [[...old, ...fresh], settings('unexpected')],
    [[...old, ...fresh], { bindings: [] }],
    [[...old, { ...fresh[0], service: 'wrong' }, fresh[1]], settings('indexed')],
  ]) assert.throws(() => selectProductionReleaseConfig(input[0], input[1], input[2]));
});
