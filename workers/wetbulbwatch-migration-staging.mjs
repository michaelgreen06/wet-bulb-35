// Isolated Access-gated staging only. Never attach a production hostname.
// A synthetic host header exercises the *unmodified* migration decision tree
// against the staging Worker/DO/R2, without routing to production resources.
import migration from "./wetbulbwatch-migration-edge.mjs";
export { WeatherGate } from "./wetbulbwatch-migration-edge.mjs";

const HOSTS = new Set(["www.wetbulb35.com", "wetbulb35.com", "www.wetbulbwatch.com", "wetbulbwatch.com"]);
const STAGE = "wetbulbwatch-migration-staging.mgdevstuff.workers.dev";
export default {
  fetch(request, env, context) {
    if (env.MIGRATION_STAGING_MODE !== "isolated" || env.MIGRATION_STAGING_HOSTNAME !== STAGE ||
        new URL(request.url).hostname !== STAGE) return new Response("Not Found", { status: 404 });
    const selected = request.headers.get("x-migration-test-host") || "www.wetbulbwatch.com";
    if (!HOSTS.has(selected)) return new Response("Not Found", { status: 404 });
    const url = new URL(request.url);
    url.hostname = selected;
    url.protocol = "https:";
    url.port = "";
    const headers = new Headers(request.headers);
    headers.delete("x-migration-test-host");
    const rewritten = new Request(url, { method: request.method, headers, body: request.body,
      duplex: request.body ? "half" : undefined, redirect: "manual" });
    return migration.fetch(rewritten, env, context);
  },
};
