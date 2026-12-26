import assert from "node:assert/strict";
import { spawnSync, execFile } from "node:child_process";
import http from "node:http";
import path from "node:path";
import test from "node:test";
import { promisify } from "node:util";

const root = path.resolve(import.meta.dirname, "..");
const harness = path.join(root, "scripts/staging-load-harness.mjs");
function run(...args) { return spawnSync(process.execPath, [harness, ...args], { cwd: root, encoding: "utf8", timeout: 30_000 }); }
function output(result) { assert.equal(result.status, 0, result.stderr); return JSON.parse(result.stdout); }

test("load harness includes warm weather request in the twenty-request cap", () => {
  const defaultRun = output(run("--mode=fake"));
  assert.equal(defaultRun.bounds.weather_measured_requests, 4);
  assert.equal(defaultRun.bounds.weather_total_requests, 5);
  const maxRun = output(run("--mode=fake", "--weather-requests=19"));
  assert.equal(maxRun.bounds.weather_total_requests, 20);
  const rejected = run("--mode=fake", "--weather-requests=20");
  assert.notEqual(rejected.status, 0);
  assert.match(rejected.stderr, /weather-requests must be an integer from 0 to 19/);
});

test("HTML-only harness mode performs zero weather requests", () => {
  const result = output(run("--mode=fake", "--weather-requests=0"));
  assert.equal(result.bounds.weather_measured_requests, 0);
  assert.equal(result.bounds.weather_total_requests, 0);
  assert.equal(result.warm_status, null);
  assert.equal(result.weather.count, 0);
  assert.deepEqual(result.weather.statuses, {});
});

test("local load mode rejects public hosts before sending any request", () => {
  for (const origin of ["https://www.wetbulbwatch.com", "https://wetbulbwatch.com", "https://example.org", "https://www.wetbulb35.com.evil.example"]) {
    const result = run("--mode=local", `--origin=${origin}`, "--html-requests=1", "--weather-requests=0");
    assert.notEqual(result.status, 0, origin);
    assert.match(result.stderr, /local origin must be an HTTP loopback host/, origin);
  }
  const httpsLoopback = run("--mode=local", "--origin=https://127.0.0.1:12345", "--html-requests=1", "--weather-requests=0");
  assert.match(httpsLoopback.stderr, /local origin must be an HTTP loopback host/);
});

test("load harness never follows redirects from its approved target", async () => {
  let redirectedRequests = 0;
  const server = http.createServer((request, response) => {
    if (request.url === "/unexpected") redirectedRequests++;
    response.writeHead(request.url === "/unexpected" ? 200 : 302, { location: "/unexpected" });
    response.end();
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const { stdout } = await promisify(execFile)(process.execPath, [harness, "--mode=local", `--origin=http://127.0.0.1:${server.address().port}`, "--html-requests=1", "--weather-requests=0"], { cwd: root, timeout: 30_000 });
    const result = JSON.parse(stdout);
    assert.deepEqual(result.html.statuses, { 302: 1 });
    assert.equal(redirectedRequests, 0);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
