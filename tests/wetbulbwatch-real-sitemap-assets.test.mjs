import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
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
