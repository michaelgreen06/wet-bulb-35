#!/usr/bin/env node
// Read-only Cloudflare cutover identity capture. External R2/DO data needs a
// separate owner-agreed snapshot and restore test; this file never claims one.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

const API = "https://api.cloudflare.com/client/v4";
const OLD = "wetbulb35.com";
const NEW = "wetbulbwatch.com";

export async function captureBaseline({ fetchImpl = fetch, token, accountId } = {}) {
  if (!token || !accountId) throw new Error("Scoped read credentials are required");
  async function read(resource) {
    const r = await fetchImpl(`${API}${resource}`, { method: "GET", redirect: "error",
      headers: { Authorization: `Bearer ${token}`, Accept: "application/json" }, signal: AbortSignal.timeout(15_000) });
    if (!r.ok) throw new Error(`Cloudflare read failed: ${r.status}`);
    const body = await r.json();
    if (!body.success) throw new Error("Cloudflare read returned success=false");
    return body.result;
  }
  const zones = {};
  for (const name of [OLD, NEW]) {
    const matches = await read(`/zones?name=${encodeURIComponent(name)}`);
    const exact = matches.filter((zone) => zone.name === name && zone.account?.id === accountId && zone.status === "active");
    if (exact.length !== 1) throw new Error(`Expected one active ${name} zone in the selected account`);
    const zone = exact[0];
    const dns = [];
    for (const host of [name, `www.${name}`]) {
      const records = await read(`/zones/${zone.id}/dns_records?name=${encodeURIComponent(host)}`);
      for (const record of records.filter((entry) => ["A", "AAAA", "CNAME"].includes(entry.type))) {
        dns.push({ id: record.id, name: record.name, type: record.type, content: record.content, proxied: record.proxied, ttl: record.ttl });
      }
    }
    const rules = await read(`/zones/${zone.id}/rulesets`);
    zones[name] = { id: zone.id, dns, redirectRulesets: rules.filter((rule) => rule.phase === "http_request_dynamic_redirect")
      .map(({ id, name: ruleName, phase, version }) => ({ id, name: ruleName, phase, version })) };
  }
  const domains = (await read(`/accounts/${accountId}/workers/domains`))
    .filter((binding) => [OLD, `www.${OLD}`, NEW, `www.${NEW}`].includes(binding.hostname))
    .map(({ id, hostname, service, environment, enabled, cert_id }) => ({ id, hostname, service, environment, enabled, cert_id }));
  const versions = {};
  for (const [label, script] of [["oldWorkerVersion", "wetbulb35-weather-production"], ["oldApexVersion", "wetbulb35-apex-redirect"]]) {
    const result = await read(`/accounts/${accountId}/workers/scripts/${script}/deployments`);
    const newest = [...(Array.isArray(result) ? result : result?.deployments || [])]
      .sort((a, b) => Date.parse(b.created_on) - Date.parse(a.created_on))[0];
    if (newest?.versions?.length !== 1 || newest.versions[0].percentage !== 100) throw new Error(`No unambiguous active ${script} version`);
    versions[label] = newest.versions[0].version_id;
  }
  if (domains.filter((d) => d.hostname === `www.${OLD}` && d.service === "wetbulb35-weather-production").length !== 1 ||
      domains.filter((d) => d.hostname === OLD && d.service === "wetbulb35-apex-redirect").length !== 1) {
    throw new Error("Old production custom-domain mappings are not in the expected state");
  }
  return { schemaVersion: 1, capturedAt: new Date().toISOString(), zones, domains, ...versions,
    note: "Cloudflare routing baseline only; separately verify an external R2/DO data snapshot and restore path." };
}

export function saveBaseline(file, snapshot) {
  const parent = path.dirname(file);
  fs.mkdirSync(parent, { recursive: true, mode: 0o700 });
  if (fs.statSync(parent).mode & 0o077) throw new Error("Baseline directory must be private");
  let fd;
  try {
    fd = fs.openSync(file, "wx", 0o600);
    fs.writeFileSync(fd, JSON.stringify(snapshot, null, 2) + "\n");
    fs.fsyncSync(fd);
  } finally { if (fd !== undefined) fs.closeSync(fd); }
  const directory = fs.openSync(parent, "r");
  try { fs.fsyncSync(directory); } finally { fs.closeSync(directory); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const root = path.join(os.homedir(), ".local/share/wetbulb35/migration-backups");
  const file = path.join(root, `routing-baseline-${new Date().toISOString().replace(/[:.]/g, "-")}.json`);
  const result = await captureBaseline({ token: process.env.CLOUDFLARE_API_TOKEN, accountId: process.env.CLOUDFLARE_ACCOUNT_ID });
  saveBaseline(file, result);
  console.log(`Private routing baseline saved: ${file}; separately snapshot R2/DO data before any cutover.`);
}
