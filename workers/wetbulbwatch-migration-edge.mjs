// Cutover entrypoint only. The existing production Worker stays unchanged until
// the separately approved migration config explicitly selects this module.
import site from "./hono-page-renderer.mjs";
export { WeatherGate } from "./weather-edge.mjs";

const ORIGIN = "https://www.wetbulbwatch.com";
const HOSTS = new Set(["www.wetbulb35.com", "wetbulb35.com", "www.wetbulbwatch.com", "wetbulbwatch.com"]);
const HSTS = "max-age=63072000";
const blocked = (status) => new Response(status === 404 ? "Not Found" : "Migration configuration unavailable", {
  status, headers: { "cache-control": "no-store", "strict-transport-security": HSTS },
});

// Never permanently redirect an old API endpoint, including aliases that a
// downstream router may decode, collapse, or interpret as a path delimiter.
export function mayBeApi(pathname) {
  let decoded = pathname;
  for (let depth = 0; depth < 8; depth++) {
    const route = decoded.replaceAll("\\", "/").replace(/\/+/g, "/");
    const beforeDelimiter = route.split(/[?#]/, 1)[0];
    if (beforeDelimiter === "/api" || beforeDelimiter.startsWith("/api/") ||
        route.split("/").some((part) => part === "." || part === "..")) return true;
    if (!decoded.includes("%")) return false;
    try { decoded = decodeURIComponent(decoded); } catch { return true; }
  }
  return true; // An unbounded/ambiguous decoder must not yield a permanent redirect.
}

export async function migrateRequest(request, env, executionContext, originWorker = site) {
  const incoming = new URL(request.url);
  const host = incoming.hostname;
  if (env?.MIGRATION_CANONICAL_ORIGIN !== ORIGIN || env?.CANONICAL_ORIGIN !== ORIGIN) return blocked(503);
  if (!HOSTS.has(host)) return blocked(404);
  // In production Siteverify expects the real request hostname. Preserve the
  // original secret, R2 binding and WeatherGate quota for old-host APIs.
  // Only the separately named isolated staging Worker may verify the
  // staging-host Turnstile challenge while simulating an old/new page host.
  // The production cutover config has no staging mode or hostname.
  const testHostname = env.MIGRATION_STAGING_MODE === "isolated" &&
    env.MIGRATION_STAGING_HOSTNAME === "wetbulbwatch-migration-staging.mgdevstuff.workers.dev"
    ? env.MIGRATION_STAGING_HOSTNAME : host;
  const hostEnv = { ...env, WEATHER_TURNSTILE_HOSTNAME: testHostname };
  if (host === "www.wetbulbwatch.com" || !["GET", "HEAD"].includes(request.method) || mayBeApi(incoming.pathname)) {
    return originWorker.fetch(request, hostEnv, executionContext);
  }
  const destination = new URL(request.url);
  destination.protocol = "https:";
  destination.hostname = "www.wetbulbwatch.com";
  destination.port = "";
  if (incoming.pathname !== "/" && !incoming.pathname.endsWith("/")) {
    // Internal resolution collapses the existing slashless/canonical and
    // historical alias redirect into the *one* externally visible hop.
    const headers = new Headers(request.headers);
    headers.delete("cookie");
    headers.delete("authorization");
    const probe = new Request(destination.toString(), { method: request.method, headers });
    const resolved = await originWorker.fetch(probe, hostEnv, executionContext);
    if ([301, 308].includes(resolved.status)) {
      const location = resolved.headers.get("location");
      if (!location) return blocked(503);
      const canonical = new URL(location, destination);
      if (canonical.origin !== ORIGIN || canonical.search !== destination.search || canonical.href === destination.href) return blocked(503);
      destination.href = canonical.href;
    } else if (resolved.status >= 500) return blocked(503);
  }
  return new Response(null, {
    status: 308,
    headers: { location: destination.toString(), "cache-control": "no-store", "strict-transport-security": HSTS },
  });
}

export default { fetch(request, env, context) { return migrateRequest(request, env, context); } };
