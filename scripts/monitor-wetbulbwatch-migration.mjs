#!/usr/bin/env node
// Read-only cutover monitor. No weather/forecast provider requests or rollback.
import { pathToFileURL } from "node:url";

const NEW = "https://www.wetbulbwatch.com";
const OLD = "https://www.wetbulb35.com";
const CITY = "/wetbulb-temperature/united-states/texas/houston/";
const HOSTS = ["www.wetbulb35.com", "wetbulb35.com", "www.wetbulbwatch.com", "wetbulbwatch.com"];
const WORKER = "wetbulb35-weather-production";

async function request(fetchImpl, url, headers = {}) {
  return fetchImpl(url, { method: "GET", redirect: "manual", headers: { "User-Agent": "WetBulbWatch-Migration-Monitor/1.0", ...headers }, signal: AbortSignal.timeout(12_000) });
}

export async function checkMigration({ fetchImpl = fetch } = {}) {
  const failures = [];
  async function check(name, url, verify) {
    try {
      const response = await request(fetchImpl, url);
      if (!(await verify(response))) failures.push(`${name}:${response.status}`);
    } catch (error) { failures.push(`${name}:${error.name || "request_error"}`); }
  }
  for (const pathname of ["/", CITY]) {
    await check(`new_html:${pathname}`, `${NEW}${pathname}`, async (r) =>
      r.status === 200 && (await r.text()).includes(`<link rel="canonical" href="${NEW}${pathname}">`));
  }
  await check("new_robots", `${NEW}/robots.txt`, async (r) => r.status === 200 && (await r.text()).includes(`Sitemap: ${NEW}/sitemap.xml`));
  await check("new_sitemap", `${NEW}/sitemap.xml`, async (r) => r.status === 200 && (await r.text()).includes(`${NEW}/sitemaps/`));
  for (const [host, pathname, target] of [
    ["www.wetbulb35.com", "/", `${NEW}/`],
    ["wetbulb35.com", "/", `${NEW}/`],
    ["wetbulbwatch.com", "/", `${NEW}/`],
    ["www.wetbulb35.com", CITY.slice(0, -1), `${NEW}${CITY}?unit=c`],
    ["wetbulb35.com", CITY, `${NEW}${CITY}?unit=c`],
  ]) {
    const query = target.includes("?") ? "?unit=c" : "";
    await check(`redirect:${host}:${pathname}`, `https://${host}${pathname}${query}`, async (r) =>
      r.status === 308 && r.headers.get("location") === target);
  }
  for (const [host, pathname] of [
    [OLD, "/api/inhabited-hotspots"], [OLD, "/api/global-grid-hotspots"],
    [NEW, "/api/inhabited-hotspots"],
  ]) {
    await check(`api:${host}:${pathname}`, `${host}${pathname}`, async (r) => {
      if (r.status !== 200 || !r.headers.get("content-type")?.includes("json")) return false;
      const body = await r.json();
      return body.schemaVersion === 1 && Array.isArray(body.hotspots) && body.hotspots.length > 0 &&
        Date.parse(body.validTo) > Date.now();
    });
  }
  return { ok: failures.length === 0, failures };
}

export async function checkBindings({ fetchImpl = fetch, token, accountId, expectedVersion } = {}) {
  if (!token || !accountId || !expectedVersion) return { ok: false, failures: ["missing_control_plane_identity"] };
  const failures = [];
  async function read(path) {
    const r = await request(fetchImpl, `https://api.cloudflare.com/client/v4/accounts/${accountId}${path}`, { Authorization: `Bearer ${token}`, Accept: "application/json" });
    if (!r.ok) throw new Error(`Cloudflare status ${r.status}`);
    const json = await r.json();
    if (!json.success) throw new Error("Cloudflare read failed");
    return json.result;
  }
  try {
    const [domains, result] = await Promise.all([read("/workers/domains"), read(`/workers/scripts/${WORKER}/deployments`)]);
    for (const hostname of HOSTS) {
      const found = (Array.isArray(domains) ? domains : []).filter((d) => d.hostname === hostname);
      if (found.length !== 1 || found[0].service !== WORKER || found[0].environment !== "production" ||
          found[0].enabled === false || !found[0].cert_id) failures.push(`binding:${hostname}`);
    }
    const deployments = Array.isArray(result) ? result : result?.deployments || [];
    const current = [...deployments].sort((a, b) => Date.parse(b.created_on) - Date.parse(a.created_on))[0];
    if (current?.versions?.length !== 1 || current.versions[0].version_id !== expectedVersion || current.versions[0].percentage !== 100) failures.push("version_mismatch");
  } catch { failures.push("control_plane_read_failed"); }
  return { ok: failures.length === 0, failures };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { CLOUDFLARE_ACCOUNT_ID: accountId, CLOUDFLARE_API_TOKEN: token, MIGRATION_EXPECTED_VERSION: expectedVersion } = process.env;
  const [publicResult, control] = await Promise.all([checkMigration(), checkBindings({ token, accountId, expectedVersion })]);
  const failures = [...publicResult.failures, ...control.failures];
  console.log(JSON.stringify({ ok: failures.length === 0, failures }));
  if (failures.length) process.exitCode = 1;
}
