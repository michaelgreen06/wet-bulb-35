import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { generateSitemaps } from "../scripts/generate-sitemaps.js";
import { prepareWetBulbWatchAssets } from "../scripts/prepare-wetbulbwatch-preview-assets.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const source = path.join(root, "public");
const oldOrigin = "https://www.wetbulb35.com";
const newOrigin = "https://www.wetbulbwatch.com";

// Exercise the committed production sitemap tree, not a hand-built three-file fixture.
test("migration preview rewrites every committed sitemap member and preserves the index graph", () => {
  const temp = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), "wetbulbwatch-real-sitemaps-"));
  try {
    const output = path.join(temp, "preview");
    const { sitemapMembers } = prepareWetBulbWatchAssets({ sourceDir: source, outputDir: output });
    const sourceIndex = fs.readFileSync(path.join(source, "sitemap.xml"), "utf8");
    const previewIndex = fs.readFileSync(path.join(output, "sitemap.xml"), "utf8");
    const members = fs.readdirSync(path.join(source, "sitemaps")).filter((name) => name.endsWith(".xml"));
    assert.equal(sitemapMembers, members.length);
    assert.ok(members.length >= 50, "expected the real sitemap inventory");
    assert.equal(previewIndex, sourceIndex.replaceAll(oldOrigin, newOrigin));
    assert.equal(fs.readFileSync(path.join(output, "robots.txt"), "utf8"),
      fs.readFileSync(path.join(source, "robots.txt"), "utf8").replaceAll(oldOrigin, newOrigin));
    for (const name of members) {
      const pathname = `/sitemaps/${name}`;
      assert.ok(previewIndex.includes(`${newOrigin}${pathname}`), `index missing ${name}`);
      const original = fs.readFileSync(path.join(source, pathname), "utf8");
      const migrated = fs.readFileSync(path.join(output, pathname), "utf8");
      assert.equal(migrated, original.replaceAll(oldOrigin, newOrigin), name);
      assert.ok(migrated.includes(`<loc>${newOrigin}/`), `member missing new location: ${name}`);
      assert.ok(!migrated.includes("wetbulb35.com"), `member retains old host: ${name}`);
    }
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test("new-host sitemap regeneration preserves every route and lastmod, but requires an explicit origin", () => {
  const temp = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), "wetbulbwatch-regenerate-"));
  try {
    const dataPath = path.join(root, "scripts/resolved_cities.json");
    const lastmod = "2026-09-13";
    const oldDir = path.join(temp, "old");
    const newDir = path.join(temp, "new");
    const oldResult = generateSitemaps({ dataPath, outputDir: oldDir, baseUrl: oldOrigin, lastmod });
    const newResult = generateSitemaps({ dataPath, outputDir: newDir, baseUrl: newOrigin, lastmod });
    assert.deepEqual(newResult, oldResult);
    for (const name of ["sitemap.xml", ...oldResult.members.map((member) => `sitemaps/${member}`)]) {
      const oldXml = fs.readFileSync(path.join(oldDir, name), "utf8");
      const newXml = fs.readFileSync(path.join(newDir, name), "utf8");
      assert.equal(newXml, oldXml.replaceAll(oldOrigin, newOrigin), name);
      assert.ok(!newXml.includes("wetbulb35.com"), name);
    }
    const generator = fs.readFileSync(path.join(root, "scripts/generate-sitemaps.js"), "utf8");
    assert.match(generator, /NEXT_PUBLIC_SITE_URL \|\| DEFAULT_BASE_URL/);
    const checklist = fs.readFileSync(path.join(root, "docs/wetbulbwatch-migration-checklist.md"), "utf8");
    assert.match(checklist, /sitemap regeneration.*old-host default.*NEXT_PUBLIC_SITE_URL/is);
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});
