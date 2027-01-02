#!/usr/bin/env node
// A routine release must retain whichever migration phase and domain bindings
// are live. Phase transitions use a separately approved release, never this script.
import { pathToFileURL } from 'node:url';

const WORKER = 'wetbulb35-weather-production';
const OLD_APEX = 'wetbulb35-apex-redirect';
const HOSTS = new Set(['www.wetbulb35.com', 'wetbulb35.com', 'www.wetbulbwatch.com', 'wetbulbwatch.com']);
const CONFIGS = {
  prepare: 'wrangler.weather-wetbulbwatch-prepare.toml',
  indexed: 'wrangler.weather-wetbulbwatch-indexed.toml',
  redirect: 'wrangler.weather-wetbulbwatch-cutover.toml',
};

export function selectProductionReleaseConfig(domains, settings) {
  if (!Array.isArray(domains) || !settings || !Array.isArray(settings.bindings)) throw new Error('Cannot verify live production bindings');
  const relevant = domains.filter(domain => HOSTS.has(domain.hostname));
  const byHost = hostname => {
    const found = relevant.filter(domain => domain.hostname === hostname);
    if (found.length !== 1 || found[0].enabled === false) throw new Error('Required custom domain is missing or ambiguous');
    return found[0];
  };
  if (domains.some(domain => domain.service === WORKER && !HOSTS.has(domain.hostname))) throw new Error('Unknown production domain would be dropped');
  if (byHost('www.wetbulb35.com').service !== WORKER) throw new Error('Old www binding changed');
  const newHosts = relevant.filter(domain => domain.hostname.endsWith('.wetbulbwatch.com') || domain.hostname === 'wetbulbwatch.com');
  const bindings = name => settings.bindings.filter(binding => binding.name === name && binding.type === 'plain_text');
  const phaseValues = bindings('MIGRATION_PHASE');
  const originValues = bindings('CANONICAL_ORIGIN');
  if (newHosts.length === 0) {
    if (phaseValues.length || originValues.length !== 1 || originValues[0].text !== 'https://www.wetbulb35.com' ||
        byHost('wetbulb35.com').service !== OLD_APEX) throw new Error('Legacy release state changed');
    return 'wrangler.weather-production-domain.toml';
  }
  if (newHosts.length !== 2 || byHost('www.wetbulbwatch.com').service !== WORKER ||
      byHost('wetbulbwatch.com').service !== WORKER || phaseValues.length !== 1 ||
      originValues.length !== 1 || originValues[0].text !== 'https://www.wetbulbwatch.com') throw new Error('Incomplete new-domain release state');
  const phase = phaseValues[0].text;
  if (!Object.hasOwn(CONFIGS, phase)) throw new Error('Unknown migration phase');
  if (byHost('wetbulb35.com').service !== (phase === 'redirect' ? WORKER : OLD_APEX)) {
    throw new Error('Old apex binding disagrees with migration phase');
  }
  return CONFIGS[phase];
}

export async function readReleaseConfig({ fetchImpl = fetch, token, accountId }) {
  if (!token || !accountId) throw new Error('Cloudflare credentials required for read-only release preflight');
  const base = `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(accountId)}`;
  const headers = { Authorization: `Bearer ${token}`, Accept: 'application/json' };
  const fetchResult = async path => {
    const response = await fetchImpl(base + path, { headers, signal: AbortSignal.timeout(20_000) });
    if (!response.ok) throw new Error('Cloudflare release preflight unavailable');
    const body = await response.json();
    if (!body.success) throw new Error('Cloudflare release preflight failed');
    return body.result;
  };
  const domains = await fetchResult('/workers/domains');
  const settings = await fetchResult(`/workers/scripts/${WORKER}/settings`);
  return selectProductionReleaseConfig(domains, settings);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    console.log(await readReleaseConfig({ token: process.env.CLOUDFLARE_API_TOKEN, accountId: process.env.CLOUDFLARE_ACCOUNT_ID }));
  } catch (error) {
    console.error('Production release configuration preflight refused:', error?.message || 'unknown error');
    process.exitCode = 2;
  }
}
