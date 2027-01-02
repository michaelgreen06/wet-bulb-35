import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { captureBaseline, saveBaseline } from "../scripts/capture-wetbulbwatch-cutover-baseline.mjs";

const OLD = "wetbulb35.com", NEW = "wetbulbwatch.com";
test("read-only baseline captures exact old bindings, active versions and parking DNS without credentials", async () => {
  const paths = [];
  const fetchImpl = async (url, options) => {
    paths.push(url);
    assert.equal(options.method, "GET");
    assert.ok(options.headers.Authorization.startsWith("Bearer "));
    assert.equal(options.body, undefined);
    const p = new URL(url).pathname;
    const name = new URL(url).searchParams.get("name");
    let result;
    if (p.endsWith("/zones")) result = [{ id: name === OLD ? "old-zone" : "new-zone", name, account: { id: "account" }, status: "active" }];
    else if (p.endsWith("/workers/domains")) result = [
      { id: "binding-old-www", hostname: "www.wetbulb35.com", service: "wetbulb35-weather-production", environment: "production", cert_id: "cert-a" },
      { id: "binding-old-apex", hostname: OLD, service: "wetbulb35-apex-redirect", environment: "production", cert_id: "cert-b" },
    ];
    else if (p.endsWith("/deployments")) result = { deployments: [{ created_on: "2026-11-12T00:00:00Z", versions: [{ version_id: p.includes("apex") ? "old-apex-version" : "old-www-version", percentage: 100 }] }] };
    else if (p.endsWith("/dns_records")) result = [{ id: "record", name, type: "CNAME", content: "parking.example", proxied: true }];
    else if (p.endsWith("/rulesets")) result = [{ id: "redirect-rules", phase: "http_request_dynamic_redirect", version: "1" }];
    else throw new Error(p);
    return Response.json({ success: true, result });
  };
  const result = await captureBaseline({ fetchImpl, token: "a-private-token", accountId: "account" });
  assert.equal(result.schemaVersion, 1);
  assert.equal(result.oldWorkerVersion, "old-www-version");
  assert.equal(result.oldApexVersion, "old-apex-version");
  assert.equal(result.domains.length, 2);
  assert.equal(result.zones[NEW].dns.length, 2);
  assert.ok(paths.every((url) => url.startsWith("https://api.cloudflare.com/client/v4/")));
  assert.ok(!JSON.stringify(result).includes("a-private-token"));
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "migration-baseline-test-"));
  try {
    const file = path.join(folder, "baseline.json");
    saveBaseline(file, result);
    assert.equal(fs.statSync(file).mode & 0o777, 0o600);
    assert.equal(JSON.parse(fs.readFileSync(file, "utf8")).oldWorkerVersion, "old-www-version");
    assert.throws(() => saveBaseline(file, result), /exist|refus/i);
  } finally { fs.rmSync(folder, { recursive: true, force: true }); }
});
