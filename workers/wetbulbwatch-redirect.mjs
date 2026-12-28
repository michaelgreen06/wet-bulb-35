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
    // URL.pathname retains percent-encoding. A downstream decoder can turn
    // nested encodings, traversal or an encoded backslash into an API path,
    // so never issue a cacheable redirect for one of those aliases. Fail closed
    // if the path cannot be decoded or exceeds our bounded decoding depth.
    let decodedPath = url.pathname;
    let blocked = false;
    for (let depth = 0; depth < 8; depth++) {
      // A downstream router may coalesce repeated slashes before matching /api.
      const routePath = decodedPath.replaceAll("\\", "/").replace(/\/+/g, "/");
      // Some downstream decoders split an encoded query/fragment delimiter
      // before routing. Do not migrate a disguised old-host API request.
      const routedBeforeDelimiter = routePath.split(/[?#]/, 1)[0];
      if (routedBeforeDelimiter === "/api" || routedBeforeDelimiter.startsWith("/api/") || routePath.split("/").some((part) => part === "." || part === "..")) {
        blocked = true;
        break;
      }
      if (!decodedPath.includes("%")) break;
      try {
        decodedPath = decodeURIComponent(decodedPath);
      } catch {
        blocked = true;
        break;
      }
    }
    const finalRoutePath = decodedPath.replaceAll("\\", "/").replace(/\/+/g, "/");
    const finalBeforeDelimiter = finalRoutePath.split(/[?#]/, 1)[0];
    if (blocked || decodedPath.includes("%") || finalBeforeDelimiter === "/api" ||
        finalBeforeDelimiter.startsWith("/api/") ||
        finalRoutePath.split("/").some((part) => part === "." || part === "..")) {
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
        // Avoid an explicitly cacheable 308 during a reversible cutover.
        "cache-control": "no-store",
        "strict-transport-security": HSTS,
      },
    });
  },
};
