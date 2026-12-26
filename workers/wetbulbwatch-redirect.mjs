// Offline migration candidate only. No Wrangler route points at this module.
const OLD_HOSTS = new Set(["www.wetbulb35.com", "wetbulb35.com"]);
const NEW_HOST = "www.wetbulbwatch.com";
const HSTS = "max-age=63072000";

export default {
  async fetch(request) {
    const url = new URL(request.url);
    if (!OLD_HOSTS.has(url.hostname)) {
      return new Response("Not Found", { status: 404, headers: { "strict-transport-security": HSTS } });
    }
    if (request.method !== "GET" && request.method !== "HEAD") {
      return new Response("Method Not Allowed", { status: 405, headers: { allow: "GET, HEAD", "strict-transport-security": HSTS } });
    }
    // The new-host API is not production-equivalent yet. Keep the old API
    // service attached until parity is verified; never permanently redirect
    // its clients (including the independent forecast archiver) to a 404.
    // URL.pathname retains percent-encoded letters and slashes. Guard decoded
    // API aliases too, so a downstream decoder cannot turn a cached 308 into
    // a permanent redirect of an old-host API client.
    let decodedPath;
    try {
      decodedPath = decodeURIComponent(url.pathname);
    } catch {
      decodedPath = url.pathname;
    }
    if (decodedPath === "/api" || decodedPath.startsWith("/api/")) {
      return new Response(request.method === "HEAD" ? null : "Old-host API service required", {
        status: 503,
        headers: { "cache-control": "no-store", "strict-transport-security": HSTS },
      });
    }

    url.protocol = "https:";
    url.hostname = NEW_HOST;
    url.port = "";
    return new Response(null, {
      status: 308,
      headers: {
        location: url.toString(),
        "cache-control": "public, max-age=14400, must-revalidate",
        "strict-transport-security": HSTS,
      },
    });
  },
};
