import assert from "node:assert/strict";
import test from "node:test";

import worker from "../workers/wetbulbwatch-redirect.mjs";

const target = "https://www.wetbulbwatch.com";

for (const pathname of ["/", "/about", "/wetbulb-temperature/", "/wetbulb-temperature/united-states/texas/houston/"]) {
  test(`old www and apex preserve ${pathname} on permanent migration redirect`, async () => {
    for (const host of ["www.wetbulb35.com", "wetbulb35.com"]) {
      const response = await worker.fetch(new Request(`https://${host}${pathname}?unit=c&source=archive`));
      assert.equal(response.status, 308);
      assert.equal(response.headers.get("location"), `${target}${pathname}?unit=c&source=archive`);
      // A permanent redirect should not be cached during a reversible cutover.
      assert.equal(response.headers.get("cache-control"), "no-store");
    }
  });
}

test("encoded path and trailing slash are not rewritten", async () => {
  const response = await worker.fetch(new Request("https://www.wetbulb35.com/wetbulb-temperature/%E2%82%AC/?q=a%2Fb&q=c"));
  assert.equal(response.headers.get("location"), `${target}/wetbulb-temperature/%E2%82%AC/?q=a%2Fb&q=c`);
});

test("unknown hosts do not redirect and new canonical is not redirected", async () => {
  for (const host of ["evil.example", "wetbulbwatch.com", "www.wetbulbwatch.com", "wetbulb35.com.evil.example"]) {
    const response = await worker.fetch(new Request(`https://${host}/path?x=1`));
    assert.equal(response.status, 404);
    assert.equal(response.headers.get("location"), null);
  }
});

test("only safe navigation methods redirect", async () => {
  const head = await worker.fetch(new Request("https://www.wetbulb35.com/about", { method: "HEAD" }));
  assert.equal(head.status, 308);
  const post = await worker.fetch(new Request("https://www.wetbulb35.com/api/weather", { method: "POST" }));
  assert.equal(post.status, 405);
  assert.equal(post.headers.get("location"), null);
});

test("old API requests never redirect to an unverified new-host endpoint", async () => {
  for (const host of ["wetbulb35.com", "www.wetbulb35.com"]) {
    for (const method of ["GET", "HEAD"]) {
      const deepAlias = Array.from({ length: 9 }, (_, index) => index).reduce((path) => path.replaceAll("%", "%25"), "/%61pi/weather");
      // The final allowed decode must still check a newly exposed delimiter.
      const finalDecodeAlias = Array.from({ length: 7 }, (_, index) => index).reduce((path) => path.replaceAll("%", "%25"), "/api%3Fweather");
      const finalDecodeTraversal = Array.from({ length: 7 }, (_, index) => index).reduce((path) => path.replaceAll("%", "%25"), "/safe/%2e%2e/api/weather");
      for (const pathname of [finalDecodeAlias, finalDecodeTraversal, "/api/weather?lat=1&lon=2", "/api/forecast", "/api/inhabited-hotspots", "/api/", "/api", "/%61pi/weather", "/api%2Fweather", "/%61pi%2fweather", "/%2561pi/weather", "/api%252Fweather", "/api%255cweather", "/api%3Fweather", "/%61pi%23weather", "/%2fapi/weather", "/%252fapi/weather", "/safe/%252e%252e/api/weather", "/safe/..%252fapi/weather", deepAlias]) {
        const response = await worker.fetch(new Request(`https://${host}${pathname}`, { method }));
        assert.equal(response.status, 503, `${method} ${host}${pathname}`);
        assert.equal(response.headers.get("location"), null);
        assert.equal(response.headers.get("cache-control"), "no-store");
      }
    }
  }
  const page = await worker.fetch(new Request("https://www.wetbulb35.com/apiary/"));
  assert.equal(page.status, 308);
});
