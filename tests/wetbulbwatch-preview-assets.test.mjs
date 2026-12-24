import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { prepareWetBulbWatchAssets } from "../scripts/prepare-wetbulbwatch-preview-assets.mjs";

const OLD = "https://www.wetbulb35.com";
const NEW = "https://www.wetbulbwatch.com";

test("preview assets keep source intact and preserve sitemap routes, lastmod and robots directives", () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "wetbulbwatch-assets-"));
  try {
    const source = path.join(temp, "source");
    const target = path.join(temp, "preview");
    fs.mkdirSync(path.join(source, "sitemaps"), { recursive: true });
    const files = {
      "sitemap.xml": `<loc>${OLD}/sitemaps/sitemap-main.xml</loc>\n<lastmod>2026-09-13</lastmod>\n`,
      "sitemaps/sitemap-main.xml": `<loc>${OLD}/wetbulb-temperature/</loc>\n<lastmod>2026-09-13</lastmod>\n`,
      "robots.txt": `User-agent: *\nDisallow: /api/sitemap-index.xml\nSitemap: ${OLD}/sitemap.xml\n`,
      "assets/app.js": "const page = 'unchanged';",
    };
    fs.mkdirSync(path.join(source, "assets"));
    for (const [name, content] of Object.entries(files)) fs.writeFileSync(path.join(source, name), content);
    prepareWetBulbWatchAssets({ sourceDir: source, outputDir: target });
    for (const [name, original] of Object.entries(files)) {
      assert.equal(fs.readFileSync(path.join(source, name), "utf8"), original, `source ${name}`);
      const expected = /^(?:robots\.txt|sitemap\.xml|sitemaps\/)/.test(name) ? original.replaceAll(OLD, NEW) : original;
      assert.equal(fs.readFileSync(path.join(target, name), "utf8"), expected, `preview ${name}`);
    }
    assert.throws(() => prepareWetBulbWatchAssets({ sourceDir: source, outputDir: target }), /already exists/i);
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test("preview preparation fails closed for incomplete assets and does not create output", () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "wetbulbwatch-missing-"));
  try {
    const source = path.join(temp, "source");
    fs.mkdirSync(source);
    fs.writeFileSync(path.join(source, "robots.txt"), `Sitemap: ${OLD}/sitemap.xml`);
    assert.throws(() => prepareWetBulbWatchAssets({ sourceDir: source, outputDir: path.join(temp, "preview") }), /missing/i);
    assert.ok(!fs.existsSync(path.join(temp, "preview")));
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test("unbound preview config reads isolated assets, never production worker-assets", () => {
  const config = fs.readFileSync(new URL("../wrangler.wetbulbwatch-preview.toml", import.meta.url), "utf8");
  assert.match(config, /^directory = "worker-assets-wetbulbwatch"$/m);
});
