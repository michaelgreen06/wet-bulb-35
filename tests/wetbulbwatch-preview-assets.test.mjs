import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { JSDOM } from "jsdom";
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

test("preview sitemap and robots remove old apex URLs without changing unrelated content", () => {
  const temp = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), "wetbulbwatch-apex-"));
  try {
    const source = path.join(temp, "source");
    const target = path.join(temp, "preview");
    fs.mkdirSync(path.join(source, "sitemaps"), { recursive: true });
    fs.writeFileSync(path.join(source, "sitemap.xml"), `<loc>${OLD}/sitemaps/cities.xml</loc>`);
    fs.writeFileSync(path.join(source, "sitemaps/cities.xml"), `<loc>${OLD}/city/</loc>\n<loc>https://wetbulb35.com/other/</loc>\n<lastmod>2026-09-13</lastmod>`);
    fs.writeFileSync(path.join(source, "robots.txt"), `Sitemap: ${OLD}/sitemap.xml\nSitemap: https://wetbulb35.com/sitemap.xml\n# https://wetbulb35.com/other/`);
    prepareWetBulbWatchAssets({ sourceDir: source, outputDir: target });
    for (const name of ["sitemap.xml", "sitemaps/cities.xml", "robots.txt"]) {
      const body = fs.readFileSync(path.join(target, name), "utf8");
      assert.doesNotMatch(body, /https:\/\/(?:www\.)?wetbulb35\.com\//);
      assert.ok(body.includes(NEW));
    }
    assert.match(fs.readFileSync(path.join(source, "sitemaps/cities.xml"), "utf8"), /https:\/\/wetbulb35\.com\/other\//);
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test("preview accepts old apex sitemap index member URLs without changing member names", () => {
  const temp = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), "wetbulbwatch-apex-index-"));
  try {
    const source = path.join(temp, "source");
    const target = path.join(temp, "preview");
    fs.mkdirSync(path.join(source, "sitemaps"), { recursive: true });
    fs.writeFileSync(path.join(source, "sitemap.xml"), `<sitemapindex><sitemap><loc>https://wetbulb35.com/sitemaps/cities.xml</loc></sitemap></sitemapindex>`);
    fs.writeFileSync(path.join(source, "sitemaps/cities.xml"), `<urlset><url><loc>${OLD}/city/</loc></url></urlset>`);
    fs.writeFileSync(path.join(source, "robots.txt"), `Sitemap: ${OLD}/sitemap.xml`);
    assert.equal(prepareWetBulbWatchAssets({ sourceDir: source, outputDir: target }).sitemapMembers, 1);
    assert.equal(fs.readFileSync(path.join(target, "sitemap.xml"), "utf8"), `<sitemapindex><sitemap><loc>${NEW}/sitemaps/cities.xml</loc></sitemap></sitemapindex>`);
    assert.equal(fs.readFileSync(path.join(source, "sitemap.xml"), "utf8"), `<sitemapindex><sitemap><loc>https://wetbulb35.com/sitemaps/cities.xml</loc></sitemap></sitemapindex>`);
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test("preview refuses index and member entries with the wrong XML container", () => {
  const temp = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), "wetbulbwatch-wrong-container-"));
  try {
    const source = path.join(temp, "source");
    const target = path.join(temp, "preview");
    fs.mkdirSync(path.join(source, "sitemaps"), { recursive: true });
    fs.writeFileSync(path.join(source, "robots.txt"), `Sitemap: ${OLD}/sitemap.xml`);
    fs.writeFileSync(path.join(source, "sitemaps/cities.xml"), `<urlset><url><loc>${OLD}/city/</loc></url></urlset>`);
    fs.writeFileSync(path.join(source, "sitemap.xml"), `<sitemapindex><url><loc>${OLD}/sitemaps/cities.xml</loc></url></sitemapindex>`);
    assert.throws(() => prepareWetBulbWatchAssets({ sourceDir: source, outputDir: target }), /wrong sitemap index entry/i);
    assert.ok(!fs.existsSync(target));
    fs.writeFileSync(path.join(source, "sitemap.xml"), `<sitemapindex><sitemap><loc>${OLD}/sitemaps/cities.xml</loc></sitemap></sitemapindex>`);
    fs.writeFileSync(path.join(source, "sitemaps/cities.xml"), `<urlset><sitemap><loc>${OLD}/city/</loc></sitemap></urlset>`);
    assert.throws(() => prepareWetBulbWatchAssets({ sourceDir: source, outputDir: target }), /wrong sitemap member entry/i);
    assert.ok(!fs.existsSync(target));
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test("preview refuses sitemap loc entries outside their required container", () => {
  const temp = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), "wetbulbwatch-unwrapped-loc-"));
  try {
    const source = path.join(temp, "source");
    const target = path.join(temp, "preview");
    fs.mkdirSync(path.join(source, "sitemaps"), { recursive: true });
    fs.writeFileSync(path.join(source, "robots.txt"), `Sitemap: ${OLD}/sitemap.xml`);
    fs.writeFileSync(path.join(source, "sitemaps/cities.xml"), `<urlset><url><loc>${OLD}/city/</loc></url></urlset>`);
    fs.writeFileSync(path.join(source, "sitemap.xml"), `<sitemapindex><loc>${OLD}/sitemaps/cities.xml</loc></sitemapindex>`);
    assert.throws(() => prepareWetBulbWatchAssets({ sourceDir: source, outputDir: target }), /unwrapped sitemap index loc/i);
    assert.ok(!fs.existsSync(target));
    fs.writeFileSync(path.join(source, "sitemap.xml"), `<sitemapindex><sitemap><loc>${OLD}/sitemaps/cities.xml</loc></sitemap></sitemapindex>`);
    fs.writeFileSync(path.join(source, "sitemaps/cities.xml"), `<urlset><loc>${OLD}/city/</loc></urlset>`);
    assert.throws(() => prepareWetBulbWatchAssets({ sourceDir: source, outputDir: target }), /unwrapped sitemap member loc/i);
    assert.ok(!fs.existsSync(target));
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test("preview accepts an apex-only old robots sitemap directive", () => {
  const temp = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), "wetbulbwatch-apex-robots-"));
  try {
    const source = path.join(temp, "source");
    const target = path.join(temp, "preview");
    fs.mkdirSync(path.join(source, "sitemaps"), { recursive: true });
    fs.writeFileSync(path.join(source, "sitemap.xml"), `<loc>${OLD}/sitemaps/cities.xml</loc>`);
    fs.writeFileSync(path.join(source, "sitemaps/cities.xml"), `<loc>${OLD}/city/</loc>`);
    fs.writeFileSync(path.join(source, "robots.txt"), "User-agent: *\nSitemap: https://wetbulb35.com/sitemap.xml\n");
    assert.equal(prepareWetBulbWatchAssets({ sourceDir: source, outputDir: target }).sitemapMembers, 1);
    assert.equal(fs.readFileSync(path.join(target, "robots.txt"), "utf8"), `User-agent: *\nSitemap: ${NEW}/sitemap.xml\n`);
    fs.rmSync(target, { recursive: true });
    fs.writeFileSync(path.join(source, "robots.txt"), `User-agent: *\n# Sitemap: ${OLD}/sitemap.xml\n`);
    assert.throws(() => prepareWetBulbWatchAssets({ sourceDir: source, outputDir: target }), /robots missing expected old sitemap directive/i);
    assert.ok(!fs.existsSync(target));
    fs.writeFileSync(path.join(source, "robots.txt"), `User-agent: *\nDisallow: /\nSitemap: ${OLD}/sitemap.xml\n`);
    assert.throws(() => prepareWetBulbWatchAssets({ sourceDir: source, outputDir: target }), /robots blocks public pages/i);
    assert.ok(!fs.existsSync(target));
    fs.writeFileSync(path.join(source, "robots.txt"), `User-agent: *\nAllow: /\nSitemap: ${OLD}/sitemap.xml\nUser-agent: Googlebot\nDisallow: /wetbulb-temperature/\n`);
    assert.throws(() => prepareWetBulbWatchAssets({ sourceDir: source, outputDir: target }), /robots blocks public pages/i);
    assert.ok(!fs.existsSync(target));
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test("preview refuses an existing dangling output symlink without replacing it", () => {
  const temp = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), "wetbulbwatch-output-link-"));
  try {
    const source = path.join(temp, "source");
    const target = path.join(temp, "preview");
    fs.mkdirSync(path.join(source, "sitemaps"), { recursive: true });
    fs.writeFileSync(path.join(source, "sitemap.xml"), `<loc>${OLD}/sitemaps/cities.xml</loc>`);
    fs.writeFileSync(path.join(source, "sitemaps/cities.xml"), `<loc>${OLD}/city/</loc>`);
    fs.writeFileSync(path.join(source, "robots.txt"), `Sitemap: ${OLD}/sitemap.xml`);
    fs.symlinkSync(path.join(temp, "missing"), target);
    assert.throws(() => prepareWetBulbWatchAssets({ sourceDir: source, outputDir: target }), /output already exists/i);
    assert.ok(fs.lstatSync(target).isSymbolicLink());
    assert.equal(fs.readlinkSync(target), path.join(temp, "missing"));
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test("preview refuses an output whose parent symlink resolves inside the source", () => {
  const temp = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), "wetbulbwatch-output-parent-link-"));
  try {
    const source = path.join(temp, "source");
    fs.mkdirSync(path.join(source, "sitemaps"), { recursive: true });
    fs.writeFileSync(path.join(source, "sitemap.xml"), `<loc>${OLD}/sitemaps/cities.xml</loc>`);
    fs.writeFileSync(path.join(source, "sitemaps/cities.xml"), `<loc>${OLD}/city/</loc>`);
    fs.writeFileSync(path.join(source, "robots.txt"), `Sitemap: ${OLD}/sitemap.xml`);
    const alias = path.join(temp, "source-alias");
    fs.symlinkSync(source, alias, "dir");
    const target = path.join(alias, "preview");
    assert.throws(() => prepareWetBulbWatchAssets({ sourceDir: source, outputDir: target }), /separate from the source/i);
    assert.ok(!fs.existsSync(path.join(source, "preview")));
    assert.ok(!fs.existsSync(path.join(source, "preview.lock")));
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test("preview publication does not replace a directory created while assets are copying", () => {
  const temp = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), "wetbulbwatch-publication-race-"));
  const copy = fs.cpSync;
  try {
    const source = path.join(temp, "source");
    const target = path.join(temp, "preview");
    fs.mkdirSync(path.join(source, "sitemaps"), { recursive: true });
    fs.writeFileSync(path.join(source, "sitemap.xml"), `<loc>${OLD}/sitemaps/cities.xml</loc>`);
    fs.writeFileSync(path.join(source, "sitemaps/cities.xml"), `<loc>${OLD}/city/</loc>`);
    fs.writeFileSync(path.join(source, "robots.txt"), `Sitemap: ${OLD}/sitemap.xml`);
    fs.cpSync = (from, to, options) => {
      const result = copy(from, to, options);
      fs.mkdirSync(target);
      return result;
    };
    assert.throws(() => prepareWetBulbWatchAssets({ sourceDir: source, outputDir: target }), /already exists/i);
    assert.ok(fs.statSync(target).isDirectory());
    assert.deepEqual(fs.readdirSync(target), []);
    assert.ok(!fs.existsSync(`${target}.lock`));
  } finally {
    fs.cpSync = copy;
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test("preview publication does not replace a non-cooperating writer after the final existence check", { skip: process.platform !== "linux" }, () => {
  const temp = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), "wetbulbwatch-final-race-"));
  const lstat = fs.lstatSync;
  try {
    const source = path.join(temp, "source");
    const target = path.join(temp, "preview");
    fs.mkdirSync(path.join(source, "sitemaps"), { recursive: true });
    fs.writeFileSync(path.join(source, "sitemap.xml"), `<loc>${OLD}/sitemaps/cities.xml</loc>`);
    fs.writeFileSync(path.join(source, "sitemaps/cities.xml"), `<loc>${OLD}/city/</loc>`);
    fs.writeFileSync(path.join(source, "robots.txt"), `Sitemap: ${OLD}/sitemap.xml`);
    let checks = 0;
    fs.lstatSync = (file, ...options) => {
      if (file === target && ++checks === 2) {
        fs.mkdirSync(target);
        const error = new Error("No such file or directory");
        error.code = "ENOENT";
        throw error;
      }
      return lstat(file, ...options);
    };
    assert.throws(() => prepareWetBulbWatchAssets({ sourceDir: source, outputDir: target }), /already exists/i);
    assert.deepEqual(fs.readdirSync(target), []);
    assert.ok(!fs.existsSync(`${target}.lock`));
  } finally {
    fs.lstatSync = lstat;
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test("two cooperating preview preparers cannot publish the same output concurrently", () => {
  const temp = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), "wetbulbwatch-preview-lock-"));
  const copy = fs.cpSync;
  try {
    const source = path.join(temp, "source");
    const target = path.join(temp, "preview");
    fs.mkdirSync(path.join(source, "sitemaps"), { recursive: true });
    fs.writeFileSync(path.join(source, "sitemap.xml"), `<loc>${OLD}/sitemaps/cities.xml</loc>`);
    fs.writeFileSync(path.join(source, "sitemaps/cities.xml"), `<loc>${OLD}/city/</loc>`);
    fs.writeFileSync(path.join(source, "robots.txt"), `Sitemap: ${OLD}/sitemap.xml`);
    let overlapping = false;
    fs.cpSync = (from, to, options) => {
      if (!overlapping) {
        overlapping = true;
        assert.throws(() => prepareWetBulbWatchAssets({ sourceDir: source, outputDir: target }), /in progress/i);
      }
      return copy(from, to, options);
    };
    prepareWetBulbWatchAssets({ sourceDir: source, outputDir: target });
    assert.ok(overlapping);
    assert.equal(fs.readFileSync(path.join(target, "sitemap.xml"), "utf8"), `<loc>${NEW}/sitemaps/cities.xml</loc>`);
    assert.ok(!fs.existsSync(`${target}.lock`));
  } finally {
    fs.cpSync = copy;
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test("preview refuses an old-host link introduced in a copied asset after source validation", () => {
  const temp = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), "wetbulbwatch-copy-race-"));
  const copy = fs.cpSync;
  try {
    const source = path.join(temp, "source");
    const target = path.join(temp, "preview");
    fs.mkdirSync(path.join(source, "sitemaps"), { recursive: true });
    fs.mkdirSync(path.join(source, "assets"));
    fs.writeFileSync(path.join(source, "sitemap.xml"), `<loc>${OLD}/sitemaps/cities.xml</loc>`);
    fs.writeFileSync(path.join(source, "sitemaps/cities.xml"), `<loc>${OLD}/city/</loc>`);
    fs.writeFileSync(path.join(source, "robots.txt"), `Sitemap: ${OLD}/sitemap.xml`);
    fs.writeFileSync(path.join(source, "assets/app.js"), "const page = 'safe';");
    fs.cpSync = (from, to, options) => {
      fs.writeFileSync(path.join(source, "assets/app.js"), `const endpoint = '${OLD}/api/weather';`);
      return copy(from, to, options);
    };
    assert.throws(() => prepareWetBulbWatchAssets({ sourceDir: source, outputDir: target }), /old-host URL.*assets\/app\.js/i);
    assert.ok(!fs.existsSync(target));
    assert.ok(!fs.existsSync(`${target}.lock`));
  } finally {
    fs.cpSync = copy;
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test("preview refuses a sitemap member changed after validation but before copying", () => {
  const temp = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), "wetbulbwatch-sitemap-race-"));
  const copy = fs.cpSync;
  try {
    const source = path.join(temp, "source");
    const target = path.join(temp, "preview");
    fs.mkdirSync(path.join(source, "sitemaps"), { recursive: true });
    fs.writeFileSync(path.join(source, "sitemap.xml"), `<loc>${OLD}/sitemaps/cities.xml</loc>`);
    fs.writeFileSync(path.join(source, "sitemaps/cities.xml"), `<loc>${OLD}/city/</loc>`);
    fs.writeFileSync(path.join(source, "robots.txt"), `Sitemap: ${OLD}/sitemap.xml`);
    fs.cpSync = (from, to, options) => {
      fs.writeFileSync(path.join(source, "sitemaps/cities.xml"), "<loc>https://foreign.example/city/</loc>");
      return copy(from, to, options);
    };
    assert.throws(() => prepareWetBulbWatchAssets({ sourceDir: source, outputDir: target }), /changed during copy.*sitemaps\/cities\.xml/i);
    assert.ok(!fs.existsSync(target));
    assert.ok(!fs.existsSync(`${target}.lock`));
  } finally {
    fs.cpSync = copy;
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test("preview refuses an unindexed sitemap member introduced during copying", () => {
  const temp = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), "wetbulbwatch-added-member-"));
  const copy = fs.cpSync;
  try {
    const source = path.join(temp, "source");
    const target = path.join(temp, "preview");
    fs.mkdirSync(path.join(source, "sitemaps"), { recursive: true });
    fs.writeFileSync(path.join(source, "sitemap.xml"), `<loc>${OLD}/sitemaps/cities.xml</loc>`);
    fs.writeFileSync(path.join(source, "sitemaps/cities.xml"), `<loc>${OLD}/city/</loc>`);
    fs.writeFileSync(path.join(source, "robots.txt"), `Sitemap: ${OLD}/sitemap.xml`);
    fs.cpSync = (from, to, options) => {
      fs.writeFileSync(path.join(source, "sitemaps/extra.xml"), `<loc>${NEW}/extra/</loc>`);
      return copy(from, to, options);
    };
    assert.throws(() => prepareWetBulbWatchAssets({ sourceDir: source, outputDir: target }), /sitemap member inventory changed during copy/i);
    assert.ok(!fs.existsSync(target));
    assert.ok(!fs.existsSync(`${target}.lock`));
  } finally {
    fs.cpSync = copy;
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test("preview refuses ordinary asset inventory drift during copying", () => {
  const temp = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), "wetbulbwatch-asset-drift-"));
  const copy = fs.cpSync;
  try {
    const source = path.join(temp, "source");
    const target = path.join(temp, "preview");
    fs.mkdirSync(path.join(source, "sitemaps"), { recursive: true });
    fs.mkdirSync(path.join(source, "assets"));
    fs.writeFileSync(path.join(source, "sitemap.xml"), `<loc>${OLD}/sitemaps/cities.xml</loc>`);
    fs.writeFileSync(path.join(source, "sitemaps/cities.xml"), `<loc>${OLD}/city/</loc>`);
    fs.writeFileSync(path.join(source, "robots.txt"), `Sitemap: ${OLD}/sitemap.xml`);
    fs.writeFileSync(path.join(source, "assets/app.js"), "const app = true;");
    fs.cpSync = (from, to, options) => {
      fs.writeFileSync(path.join(source, "assets/unexpected.js"), "const extra = true;");
      return copy(from, to, options);
    };
    assert.throws(() => prepareWetBulbWatchAssets({ sourceDir: source, outputDir: target }), /asset inventory changed during copy/i);
    assert.ok(!fs.existsSync(target));
    assert.ok(!fs.existsSync(`${target}.lock`));
  } finally {
    fs.cpSync = copy;
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test("preview refuses changed non-sitemap bytes even when copied names and links are unchanged", () => {
  const temp = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), "wetbulbwatch-asset-bytes-"));
  const copy = fs.cpSync;
  try {
    const source = path.join(temp, "source");
    const target = path.join(temp, "preview");
    fs.mkdirSync(path.join(source, "sitemaps"), { recursive: true });
    fs.mkdirSync(path.join(source, "assets"));
    fs.writeFileSync(path.join(source, "sitemap.xml"), `<loc>${OLD}/sitemaps/cities.xml</loc>`);
    fs.writeFileSync(path.join(source, "sitemaps/cities.xml"), `<loc>${OLD}/city/</loc>`);
    fs.writeFileSync(path.join(source, "robots.txt"), `Sitemap: ${OLD}/sitemap.xml`);
    fs.writeFileSync(path.join(source, "assets/app.js"), "const version = 1;");
    fs.cpSync = (from, to, options) => {
      fs.writeFileSync(path.join(source, "assets/app.js"), "const version = 2;");
      return copy(from, to, options);
    };
    assert.throws(() => prepareWetBulbWatchAssets({ sourceDir: source, outputDir: target }), /asset bytes changed during copy.*assets\/app\.js/i);
    assert.ok(!fs.existsSync(target));
    assert.ok(!fs.existsSync(`${target}.lock`));
  } finally {
    fs.cpSync = copy;
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test("preview refuses asset mutation during sitemap rewrite before publication", () => {
  const temp = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), "wetbulbwatch-rewrite-race-"));
  const write = fs.writeFileSync;
  try {
    const source = path.join(temp, "source");
    const target = path.join(temp, "preview");
    fs.mkdirSync(path.join(source, "sitemaps"), { recursive: true });
    fs.mkdirSync(path.join(source, "assets"));
    write(path.join(source, "sitemap.xml"), `<loc>${OLD}/sitemaps/cities.xml</loc>`);
    write(path.join(source, "sitemaps/cities.xml"), `<loc>${OLD}/city/</loc>`);
    write(path.join(source, "robots.txt"), `Sitemap: ${OLD}/sitemap.xml`);
    write(path.join(source, "assets/app.js"), "const version = 1;");
    let mutated = false;
    fs.writeFileSync = (file, data, options) => {
      const result = write(file, data, options);
      if (!mutated && file.includes(".wetbulbwatch-preview-") && file.endsWith("sitemap.xml")) {
        mutated = true;
        write(path.join(path.dirname(file), "assets/app.js"), "const version = 2;");
      }
      return result;
    };
    assert.throws(() => prepareWetBulbWatchAssets({ sourceDir: source, outputDir: target }), /asset bytes changed before publication.*assets\/app\.js/i);
    assert.ok(mutated);
    assert.ok(!fs.existsSync(target));
    assert.ok(!fs.existsSync(`${target}.lock`));
  } finally {
    fs.writeFileSync = write;
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test("preview refuses source build mutation after copying but before publication", () => {
  const temp = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), "wetbulbwatch-source-late-race-"));
  const write = fs.writeFileSync;
  try {
    const source = path.join(temp, "source");
    const target = path.join(temp, "preview");
    fs.mkdirSync(path.join(source, "sitemaps"), { recursive: true });
    fs.mkdirSync(path.join(source, "assets"));
    write(path.join(source, "sitemap.xml"), `<loc>${OLD}/sitemaps/cities.xml</loc>`);
    write(path.join(source, "sitemaps/cities.xml"), `<loc>${OLD}/city/</loc>`);
    write(path.join(source, "robots.txt"), `Sitemap: ${OLD}/sitemap.xml`);
    write(path.join(source, "assets/app.js"), "const version = 1;");
    let mutated = false;
    fs.writeFileSync = (file, data, options) => {
      const result = write(file, data, options);
      if (!mutated && file.includes(".wetbulbwatch-preview-") && file.endsWith("sitemap.xml")) {
        mutated = true;
        write(path.join(source, "assets/app.js"), "const version = 2;");
      }
      return result;
    };
    assert.throws(() => prepareWetBulbWatchAssets({ sourceDir: source, outputDir: target }), /source asset bytes changed before publication.*assets\/app\.js/i);
    assert.ok(mutated);
    assert.ok(!fs.existsSync(target));
    assert.ok(!fs.existsSync(`${target}.lock`));
  } finally {
    fs.writeFileSync = write;
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test("preview refuses a symlink introduced after the source symlink check", () => {
  const temp = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), "wetbulbwatch-symlink-race-"));
  const copy = fs.cpSync;
  try {
    const source = path.join(temp, "source");
    const target = path.join(temp, "preview");
    fs.mkdirSync(path.join(source, "sitemaps"), { recursive: true });
    fs.mkdirSync(path.join(source, "assets"));
    fs.writeFileSync(path.join(source, "sitemap.xml"), `<loc>${OLD}/sitemaps/cities.xml</loc>`);
    fs.writeFileSync(path.join(source, "sitemaps/cities.xml"), `<loc>${OLD}/city/</loc>`);
    fs.writeFileSync(path.join(source, "robots.txt"), `Sitemap: ${OLD}/sitemap.xml`);
    fs.writeFileSync(path.join(temp, "outside.js"), "external asset");
    fs.cpSync = (from, to, options) => {
      fs.symlinkSync(path.join(temp, "outside.js"), path.join(source, "assets/app.js"));
      return copy(from, to, options);
    };
    assert.throws(() => prepareWetBulbWatchAssets({ sourceDir: source, outputDir: target }), /symlink.*assets\/app\.js/i);
    assert.ok(!fs.existsSync(target));
    assert.ok(!fs.existsSync(`${target}.lock`));
  } finally {
    fs.cpSync = copy;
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

test("preview preparation refuses a copied static asset linking back to the old host", () => {
  const temp = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), "wetbulbwatch-static-link-"));
  try {
    const source = path.join(temp, "source");
    const target = path.join(temp, "preview");
    fs.mkdirSync(path.join(source, "sitemaps"), { recursive: true });
    fs.mkdirSync(path.join(source, "assets"));
    fs.writeFileSync(path.join(source, "sitemap.xml"), `<loc>${OLD}/sitemaps/cities.xml</loc>`);
    fs.writeFileSync(path.join(source, "sitemaps/cities.xml"), `<loc>${OLD}/city/</loc>`);
    fs.writeFileSync(path.join(source, "robots.txt"), `Sitemap: ${OLD}/sitemap.xml`);
    const link = `const endpoint = "${OLD}/api/weather";`;
    fs.writeFileSync(path.join(source, "assets/app.js"), link);
    assert.throws(() => prepareWetBulbWatchAssets({ sourceDir: source, outputDir: target }), /old-host URL.*assets\/app\.js/i);
    assert.equal(fs.readFileSync(path.join(source, "assets/app.js"), "utf8"), link);
    assert.ok(!fs.existsSync(target));
    fs.writeFileSync(path.join(source, "assets/app.js"), "const image = '//wetbulb35.com/old.jpg';");
    assert.throws(() => prepareWetBulbWatchAssets({ sourceDir: source, outputDir: target }), /old-host URL.*assets\/app\.js/i);
    assert.ok(!fs.existsSync(target));
    // A CSS url() can close immediately after the hostname without a slash.
    fs.writeFileSync(path.join(source, "assets/app.js"), "const page = 'safe';");
    fs.writeFileSync(path.join(source, "assets/theme.css"), `body { background: url(${OLD}); }`);
    assert.throws(() => prepareWetBulbWatchAssets({ sourceDir: source, outputDir: target }), /old-host URL.*assets\/theme\.css/i);
    assert.ok(!fs.existsSync(target));
    fs.rmSync(path.join(source, "assets/theme.css"));
    // URL userinfo does not change the navigation hostname.
    for (const link of ["https://viewer:secret@www.wetbulb35.com/api/weather", "//viewer@wetbulb35.com/old.jpg", "https://viewer@tenant@www.wetbulb35.com/api/weather", "//viewer@tenant@wetbulb35.com/old.jpg"]) {
      assert.match(new URL(link, NEW).hostname, /^(?:www\.)?wetbulb35\.com$/);
      fs.writeFileSync(path.join(source, "assets/app.js"), `const endpoint = "${link}";`);
      assert.throws(() => prepareWetBulbWatchAssets({ sourceDir: source, outputDir: target }), /old-host URL.*assets\/app\.js/i);
      assert.ok(!fs.existsSync(target));
    }
    fs.writeFileSync(path.join(source, "assets/app.js"), `const endpoint = "${OLD}:443/api/weather";`);
    assert.throws(() => prepareWetBulbWatchAssets({ sourceDir: source, outputDir: target }), /old-host URL.*assets\/app\.js/i);
    assert.ok(!fs.existsSync(target));
    fs.writeFileSync(path.join(source, "assets/app.js"), String.raw`const endpoint = "https:\/\/www.wetbulb35.com\/api\/weather";`);
    assert.throws(() => prepareWetBulbWatchAssets({ sourceDir: source, outputDir: target }), /old-host URL.*assets\/app\.js/i);
    assert.ok(!fs.existsSync(target));
    // JSON/JS Unicode escapes can also encode the slashes in an old-host URL.
    fs.writeFileSync(path.join(source, "assets/app.js"), String.raw`const endpoint = "https:\u002f\u002fwww.wetbulb35.com\u002fapi\u002fweather";`);
    assert.throws(() => prepareWetBulbWatchAssets({ sourceDir: source, outputDir: target }), /old-host URL.*assets\/app\.js/i);
    assert.ok(!fs.existsSync(target));
    // Encoded hostname separators and scheme colon also resolve to the old host at runtime.
    fs.writeFileSync(path.join(source, "assets/app.js"), String.raw`const endpoint = "https\u003a\u002f\u002fwww\u002ewetbulb35\u002ecom\u002fapi";`);
    assert.throws(() => prepareWetBulbWatchAssets({ sourceDir: source, outputDir: target }), /old-host URL.*assets\/app\.js/i);
    assert.ok(!fs.existsSync(target));
    // JS hexadecimal escapes can hide the same URL in a bundled asset.
    fs.writeFileSync(path.join(source, "assets/app.js"), String.raw`const endpoint = "https\x3a\x2f\x2fwww\x2ewetbulb35\x2ecom\x2fapi";`);
    assert.throws(() => prepareWetBulbWatchAssets({ sourceDir: source, outputDir: target }), /old-host URL.*assets\/app\.js/i);
    assert.ok(!fs.existsSync(target));
    // Encoded hostname letters/digits also become the old origin at JS runtime.
    for (const encoded of [String.raw`https://www.\u0077etbulb35.com/api`, String.raw`https://www.wetbulb\x33\x35.com/api`]) {
      const resolved = encoded.replace(/\\u00([0-7][0-9a-f])/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16)))
        .replace(/\\x([0-7][0-9a-f])/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16)));
      assert.equal(new URL(resolved).hostname, "www.wetbulb35.com");
      fs.writeFileSync(path.join(source, "assets/app.js"), `const endpoint = "${encoded}";`);
      assert.throws(() => prepareWetBulbWatchAssets({ sourceDir: source, outputDir: target }), /old-host URL.*assets\/app\.js/i);
      assert.ok(!fs.existsSync(target));
    }
    // Browsers also percent-decode ASCII hostname punctuation before navigation.
    for (const encodedHost of ["www.wetbulb35%2ecom", "www%2ewetbulb35.com"]) {
      assert.equal(new URL(`https://${encodedHost}/api`).hostname, "www.wetbulb35.com");
      fs.writeFileSync(path.join(source, "assets/app.js"), `const endpoint = "https://${encodedHost}/api";`);
      assert.throws(() => prepareWetBulbWatchAssets({ sourceDir: source, outputDir: target }), /old-host URL.*assets\/app\.js/i);
      assert.ok(!fs.existsSync(target));
    }
    // WHATWG hostname parsing also normalizes these Unicode dot variants.
    for (const dot of ["．", "。", "｡"]) {
      const link = `https://www.wetbulb35${dot}com/api`;
      assert.equal(new URL(link).hostname, "www.wetbulb35.com");
      fs.writeFileSync(path.join(source, "assets/app.js"), `const endpoint = "${link}";`);
      assert.throws(() => prepareWetBulbWatchAssets({ sourceDir: source, outputDir: target }), /old-host URL.*assets\/app\.js/i);
      assert.ok(!fs.existsSync(target));
    }
    // IDNA compatibility folding also converts fullwidth ASCII host letters
    // and digits to the old host, not just the hostname separators.
    const fullwidthHost = "https://ｗｗｗ．ｗｅｔｂｕｌｂ３５．ｃｏｍ/api";
    assert.equal(new URL(fullwidthHost).hostname, "www.wetbulb35.com");
    fs.writeFileSync(path.join(source, "assets/app.js"), `const endpoint = "${fullwidthHost}";`);
    assert.throws(() => prepareWetBulbWatchAssets({ sourceDir: source, outputDir: target }), /old-host URL.*assets\/app\.js/i);
    assert.ok(!fs.existsSync(target));
    // A final DNS root dot denotes the same old host even though URL.hostname
    // retains the dot; do not publish this back-link in a new-origin preview.
    for (const link of ["https://www.wetbulb35.com./api/weather", "//wetbulb35.com./old.jpg"]) {
      assert.match(new URL(link, NEW).hostname, /^(?:www\.)?wetbulb35\.com\.$/);
      fs.writeFileSync(path.join(source, "assets/app.js"), `const endpoint = "${link}";`);
      assert.throws(() => prepareWetBulbWatchAssets({ sourceDir: source, outputDir: target }), /old-host URL.*assets\/app\.js/i);
      assert.ok(!fs.existsSync(target));
    }
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test("preview rejects HTML-entity-encoded old-host links in copied pages", () => {
  const temp = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), "wetbulbwatch-entities-"));
  try {
    const source = path.join(temp, "source");
    const target = path.join(temp, "preview");
    fs.mkdirSync(path.join(source, "sitemaps"), { recursive: true });
    fs.writeFileSync(path.join(source, "sitemap.xml"), `<loc>${OLD}/sitemaps/cities.xml</loc>`);
    fs.writeFileSync(path.join(source, "sitemaps/cities.xml"), `<loc>${OLD}/city/</loc>`);
    fs.writeFileSync(path.join(source, "robots.txt"), `Sitemap: ${OLD}/sitemap.xml`);
    for (const encoded of [
      "https:&#47;&#47;www.wetbulb35.com/api/weather",
      "https:&#x2f;&#x2F;www.wetbulb35&#46;com/api/weather",
      "https:&sol;&sol;www.wetbulb35&period;com/api/weather",
      "https://www.we&#116;bulb35.com/api/weather",
      "https://www.wetbulb&#x33;5.com/api/weather",
    ]) {
      fs.writeFileSync(path.join(source, "legacy.html"), `<a href="${encoded}">Legacy</a>`);
      assert.throws(() => prepareWetBulbWatchAssets({ sourceDir: source, outputDir: target }), /old-host URL.*legacy\.html/i);
      assert.ok(!fs.existsSync(target));
    }
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test("preview rejects browser-resolved semicolonless numeric entities in old-host links", () => {
  const temp = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), "wetbulbwatch-semicolonless-"));
  try {
    const source = path.join(temp, "source");
    const target = path.join(temp, "preview");
    fs.mkdirSync(path.join(source, "sitemaps"), { recursive: true });
    fs.writeFileSync(path.join(source, "sitemap.xml"), `<loc>${OLD}/sitemaps/cities.xml</loc>`);
    fs.writeFileSync(path.join(source, "sitemaps/cities.xml"), `<loc>${OLD}/city/</loc>`);
    fs.writeFileSync(path.join(source, "robots.txt"), `Sitemap: ${OLD}/sitemap.xml`);
    for (const encoded of [
      "https:&#47&#47www.wetbulb35.com/api/weather",
      "https://www.wetbulb35&#46com/api/weather",
      "https://www.wetbulb&#x33&#53.com/api/weather",
    ]) {
      const html = `<a href="${encoded}">Legacy</a>`;
      assert.equal(new JSDOM(html).window.document.querySelector("a").href, `${OLD}/api/weather`);
      fs.writeFileSync(path.join(source, "legacy.html"), html);
      assert.throws(() => prepareWetBulbWatchAssets({ sourceDir: source, outputDir: target }), /old-host URL.*legacy\.html/i);
      assert.ok(!fs.existsSync(target));
    }
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test("preview rejects old-host links in copied .htm pages", () => {
  const temp = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), "wetbulbwatch-htm-"));
  try {
    const source = path.join(temp, "source");
    const target = path.join(temp, "preview");
    fs.mkdirSync(path.join(source, "sitemaps"), { recursive: true });
    fs.writeFileSync(path.join(source, "sitemap.xml"), `<loc>${OLD}/sitemaps/cities.xml</loc>`);
    fs.writeFileSync(path.join(source, "sitemaps/cities.xml"), `<loc>${OLD}/city/</loc>`);
    fs.writeFileSync(path.join(source, "robots.txt"), `Sitemap: ${OLD}/sitemap.xml`);
    fs.writeFileSync(path.join(source, "legacy.htm"), `<a href="${OLD}/wetbulb-temperature/">Legacy</a>`);
    assert.throws(() => prepareWetBulbWatchAssets({ sourceDir: source, outputDir: target }), /old-host URL.*legacy\.htm/i);
    assert.ok(!fs.existsSync(target));
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test("preview rejects old-host links in copied XHTML pages", () => {
  const temp = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), "wetbulbwatch-xhtml-"));
  try {
    const source = path.join(temp, "source");
    const target = path.join(temp, "preview");
    fs.mkdirSync(path.join(source, "sitemaps"), { recursive: true });
    fs.writeFileSync(path.join(source, "sitemap.xml"), `<loc>${OLD}/sitemaps/cities.xml</loc>`);
    fs.writeFileSync(path.join(source, "sitemaps/cities.xml"), `<loc>${OLD}/city/</loc>`);
    fs.writeFileSync(path.join(source, "robots.txt"), `Sitemap: ${OLD}/sitemap.xml`);
    fs.writeFileSync(path.join(source, "legacy.xhtml"), `<html xmlns="http://www.w3.org/1999/xhtml"><a href="${OLD}/city/">Legacy</a></html>`);
    assert.throws(() => prepareWetBulbWatchAssets({ sourceDir: source, outputDir: target }), /old-host URL.*legacy\.xhtml/i);
    assert.ok(!fs.existsSync(target));
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test("preview scans non-sitemap assets nested beside sitemap members", () => {
  const temp = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), "wetbulbwatch-sitemap-sidecar-"));
  try {
    const source = path.join(temp, "source");
    const target = path.join(temp, "preview");
    fs.mkdirSync(path.join(source, "sitemaps"), { recursive: true });
    fs.writeFileSync(path.join(source, "sitemap.xml"), `<loc>${OLD}/sitemaps/cities.xml</loc>`);
    fs.writeFileSync(path.join(source, "sitemaps/cities.xml"), `<loc>${OLD}/city/</loc>`);
    fs.writeFileSync(path.join(source, "robots.txt"), `Sitemap: ${OLD}/sitemap.xml`);
    fs.writeFileSync(path.join(source, "sitemaps/sidecar.js"), `const endpoint = "${OLD}/api/weather";`);
    assert.throws(() => prepareWetBulbWatchAssets({ sourceDir: source, outputDir: target }), /old-host URL.*sitemaps\/sidecar\.js/i);
    assert.ok(!fs.existsSync(target));
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test("preview preparation refuses symlinked copied assets before creating output", () => {
  const temp = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), "wetbulbwatch-symlink-"));
  try {
    const source = path.join(temp, "source");
    const target = path.join(temp, "preview");
    fs.mkdirSync(path.join(source, "sitemaps"), { recursive: true });
    fs.mkdirSync(path.join(source, "assets"));
    fs.writeFileSync(path.join(source, "sitemap.xml"), `<loc>${OLD}/sitemaps/cities.xml</loc>`);
    fs.writeFileSync(path.join(source, "sitemaps/cities.xml"), `<loc>${OLD}/city/</loc>`);
    fs.writeFileSync(path.join(source, "robots.txt"), `Sitemap: ${OLD}/sitemap.xml`);
    fs.writeFileSync(path.join(temp, "outside.js"), `const endpoint = "${OLD}/api/weather";`);
    fs.symlinkSync(path.join(temp, "outside.js"), path.join(source, "assets/app.js"));
    assert.throws(() => prepareWetBulbWatchAssets({ sourceDir: source, outputDir: target }), /symlink.*assets\/app\.js/i);
    assert.ok(!fs.existsSync(target));
    fs.rmSync(path.join(source, "assets/app.js"));
    fs.symlinkSync(path.join(temp, "outside.js"), path.join(source, "sitemaps/foreign.xml"));
    assert.throws(() => prepareWetBulbWatchAssets({ sourceDir: source, outputDir: target }), /symlink.*sitemaps\/foreign\.xml/i);
    assert.ok(!fs.existsSync(target));
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test("preview rejects FIFO entries before copying an untrusted source tree", { skip: process.platform === "win32" }, () => {
  const temp = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), "wetbulbwatch-fifo-"));
  const copy = fs.cpSync;
  try {
    const source = path.join(temp, "source");
    const target = path.join(temp, "preview");
    fs.mkdirSync(path.join(source, "sitemaps"), { recursive: true });
    fs.mkdirSync(path.join(source, "assets"));
    fs.writeFileSync(path.join(source, "sitemap.xml"), `<loc>${OLD}/sitemaps/cities.xml</loc>`);
    fs.writeFileSync(path.join(source, "sitemaps/cities.xml"), `<loc>${OLD}/city/</loc>`);
    fs.writeFileSync(path.join(source, "robots.txt"), `Sitemap: ${OLD}/sitemap.xml`);
    execFileSync("mkfifo", [path.join(source, "assets", "unexpected.pipe")]);
    // Never allow the test to copy the FIFO: copyFile can block waiting for a writer.
    fs.cpSync = () => { throw new Error("copy attempted before checking special entry"); };
    assert.throws(() => prepareWetBulbWatchAssets({ sourceDir: source, outputDir: target }), /unsupported asset entry.*assets\/unexpected\.pipe/i);
    assert.ok(!fs.existsSync(target));
    assert.ok(!fs.existsSync(`${target}.lock`));
  } finally {
    fs.cpSync = copy;
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test("preview preparation refuses sitemap index references to missing members", () => {
  const temp = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), "wetbulbwatch-index-"));
  try {
    const source = path.join(temp, "source");
    const target = path.join(temp, "preview");
    fs.mkdirSync(path.join(source, "sitemaps"), { recursive: true });
    fs.writeFileSync(path.join(source, "sitemap.xml"), `<sitemapindex><sitemap><loc>${OLD}/sitemaps/present.xml</loc></sitemap><sitemap><loc>${OLD}/sitemaps/missing.xml</loc></sitemap></sitemapindex>`);
    fs.writeFileSync(path.join(source, "sitemaps/present.xml"), `<urlset><loc>${OLD}/</loc></urlset>`);
    fs.writeFileSync(path.join(source, "robots.txt"), `Sitemap: ${OLD}/sitemap.xml`);
    assert.throws(() => prepareWetBulbWatchAssets({ sourceDir: source, outputDir: target }), /missing.*sitemap.*member/i);
    assert.ok(!fs.existsSync(target));
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test("preview preparation rejects duplicate sitemap index member references", () => {
  const temp = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), "wetbulbwatch-duplicate-index-"));
  try {
    const source = path.join(temp, "source");
    const target = path.join(temp, "preview");
    fs.mkdirSync(path.join(source, "sitemaps"), { recursive: true });
    fs.writeFileSync(path.join(source, "sitemap.xml"), `<sitemapindex><sitemap><loc>${OLD}/sitemaps/present.xml</loc></sitemap><sitemap><loc>${OLD}/sitemaps/present.xml</loc></sitemap></sitemapindex>`);
    fs.writeFileSync(path.join(source, "sitemaps/present.xml"), `<urlset><loc>${OLD}/</loc></urlset>`);
    fs.writeFileSync(path.join(source, "robots.txt"), `Sitemap: ${OLD}/sitemap.xml`);
    assert.throws(() => prepareWetBulbWatchAssets({ sourceDir: source, outputDir: target }), /duplicate sitemap index member/i);
    assert.ok(!fs.existsSync(target));
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test("preview preparation rejects member names merely mentioned outside index locs", () => {
  const temp = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), "wetbulbwatch-index-coverage-"));
  try {
    const source = path.join(temp, "source");
    const target = path.join(temp, "preview");
    fs.mkdirSync(path.join(source, "sitemaps"), { recursive: true });
    fs.writeFileSync(path.join(source, "sitemap.xml"), `<sitemapindex><sitemap><loc>${OLD}/sitemaps/present.xml</loc></sitemap><!-- ${OLD}/sitemaps/hidden.xml --></sitemapindex>`);
    fs.writeFileSync(path.join(source, "sitemaps/present.xml"), `<urlset><loc>${OLD}/</loc></urlset>`);
    fs.writeFileSync(path.join(source, "sitemaps/hidden.xml"), `<urlset><loc>${OLD}/hidden/</loc></urlset>`);
    fs.writeFileSync(path.join(source, "robots.txt"), `Sitemap: ${OLD}/sitemap.xml`);
    assert.throws(() => prepareWetBulbWatchAssets({ sourceDir: source, outputDir: target }), /sitemap index missing hidden\.xml/i);
    assert.ok(!fs.existsSync(target));
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test("preview preparation does not treat commented locs as sitemap coverage", () => {
  const temp = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), "wetbulbwatch-commented-loc-"));
  try {
    const source = path.join(temp, "source");
    const target = path.join(temp, "preview");
    fs.mkdirSync(path.join(source, "sitemaps"), { recursive: true });
    fs.writeFileSync(path.join(source, "robots.txt"), `Sitemap: ${OLD}/sitemap.xml`);
    fs.writeFileSync(path.join(source, "sitemap.xml"), `<sitemapindex><loc>${OLD}/sitemaps/present.xml</loc><!-- <loc>${OLD}/sitemaps/hidden.xml</loc> --></sitemapindex>`);
    fs.writeFileSync(path.join(source, "sitemaps/present.xml"), `<urlset><loc>${OLD}/</loc></urlset>`);
    fs.writeFileSync(path.join(source, "sitemaps/hidden.xml"), `<urlset><loc>${OLD}/hidden/</loc></urlset>`);
    assert.throws(() => prepareWetBulbWatchAssets({ sourceDir: source, outputDir: target }), /sitemap index missing hidden\.xml/i);
    assert.ok(!fs.existsSync(target));
    fs.writeFileSync(path.join(source, "sitemap.xml"), `<sitemapindex><loc>${OLD}/sitemaps/present.xml</loc><loc>${OLD}/sitemaps/hidden.xml</loc></sitemapindex>`);
    fs.writeFileSync(path.join(source, "sitemaps/hidden.xml"), `<urlset><!-- <loc>${OLD}/hidden/</loc> --></urlset>`);
    assert.throws(() => prepareWetBulbWatchAssets({ sourceDir: source, outputDir: target }), /sitemap member missing page URLs/i);
    assert.ok(!fs.existsSync(target));
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test("preview preparation rejects foreign sitemap index origins before creating output", () => {
  const temp = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), "wetbulbwatch-foreign-index-"));
  try {
    const source = path.join(temp, "source");
    const target = path.join(temp, "preview");
    fs.mkdirSync(path.join(source, "sitemaps"), { recursive: true });
    fs.writeFileSync(path.join(source, "sitemap.xml"), `<sitemapindex><sitemap><loc>${OLD}/sitemaps/present.xml</loc></sitemap><sitemap><loc>https://other.example/sitemaps/foreign.xml</loc></sitemap></sitemapindex>`);
    fs.writeFileSync(path.join(source, "sitemaps/present.xml"), `<urlset><loc>${OLD}/</loc></urlset>`);
    fs.writeFileSync(path.join(source, "robots.txt"), `Sitemap: ${OLD}/sitemap.xml`);
    assert.throws(() => prepareWetBulbWatchAssets({ sourceDir: source, outputDir: target }), /unexpected sitemap index URL/i);
    assert.ok(!fs.existsSync(target));
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test("preview refuses DTD declarations that could masquerade as sitemap coverage", () => {
  const temp = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), "wetbulbwatch-dtd-loc-"));
  try {
    const source = path.join(temp, "source");
    const target = path.join(temp, "preview");
    fs.mkdirSync(path.join(source, "sitemaps"), { recursive: true });
    fs.writeFileSync(path.join(source, "robots.txt"), `Sitemap: ${OLD}/sitemap.xml`);
    fs.writeFileSync(path.join(source, "sitemaps/cities.xml"), `<urlset><loc>${OLD}/city/</loc></urlset>`);
    fs.writeFileSync(path.join(source, "sitemap.xml"), `<!DOCTYPE sitemapindex [<!ELEMENT sitemapindex (loc)><!ENTITY bogus "<loc>${OLD}/sitemaps/cities.xml</loc>">]><sitemapindex/>`);
    assert.throws(() => prepareWetBulbWatchAssets({ sourceDir: source, outputDir: target }), /doctype.*sitemap/i);
    assert.ok(!fs.existsSync(target));
    fs.writeFileSync(path.join(source, "sitemap.xml"), `<sitemapindex><loc>${OLD}/sitemaps/cities.xml</loc></sitemapindex>`);
    fs.writeFileSync(path.join(source, "sitemaps/cities.xml"), `<!DOCTYPE urlset [<!ELEMENT urlset (loc)><!ENTITY bogus "<loc>${OLD}/city/</loc>">]><urlset/>`);
    assert.throws(() => prepareWetBulbWatchAssets({ sourceDir: source, outputDir: target }), /doctype.*sitemap/i);
    assert.ok(!fs.existsSync(target));
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test("preview refuses processing instructions that can masquerade as sitemap coverage", () => {
  const temp = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), "wetbulbwatch-pi-loc-"));
  try {
    const source = path.join(temp, "source");
    const target = path.join(temp, "preview");
    fs.mkdirSync(path.join(source, "sitemaps"), { recursive: true });
    fs.writeFileSync(path.join(source, "robots.txt"), `Sitemap: ${OLD}/sitemap.xml`);
    fs.writeFileSync(path.join(source, "sitemaps/cities.xml"), `<urlset><loc>${OLD}/city/</loc></urlset>`);
    fs.writeFileSync(path.join(source, "sitemap.xml"), `<sitemapindex><?audit <loc>${OLD}/sitemaps/cities.xml</loc> ?></sitemapindex>`);
    assert.throws(() => prepareWetBulbWatchAssets({ sourceDir: source, outputDir: target }), /processing instruction.*sitemap/i);
    assert.ok(!fs.existsSync(target));
    fs.writeFileSync(path.join(source, "sitemap.xml"), `<sitemapindex><loc>${OLD}/sitemaps/cities.xml</loc></sitemapindex>`);
    fs.writeFileSync(path.join(source, "sitemaps/cities.xml"), `<urlset><?audit <loc>${OLD}/city/</loc> ?></urlset>`);
    assert.throws(() => prepareWetBulbWatchAssets({ sourceDir: source, outputDir: target }), /processing instruction.*sitemap/i);
    assert.ok(!fs.existsSync(target));
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test("preview refuses loc-like text inside XML CDATA instead of treating it as sitemap coverage", () => {
  const temp = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), "wetbulbwatch-cdata-loc-"));
  try {
    const source = path.join(temp, "source");
    const target = path.join(temp, "preview");
    fs.mkdirSync(path.join(source, "sitemaps"), { recursive: true });
    fs.writeFileSync(path.join(source, "robots.txt"), `Sitemap: ${OLD}/sitemap.xml`);
    fs.writeFileSync(path.join(source, "sitemaps/cities.xml"), `<urlset><loc>${OLD}/city/</loc></urlset>`);
    fs.writeFileSync(path.join(source, "sitemap.xml"), `<sitemapindex><![CDATA[<loc>${OLD}/sitemaps/cities.xml</loc>]]></sitemapindex>`);
    assert.throws(() => prepareWetBulbWatchAssets({ sourceDir: source, outputDir: target }), /CDATA.*sitemap/i);
    assert.ok(!fs.existsSync(target));
    fs.writeFileSync(path.join(source, "sitemap.xml"), `<sitemapindex><loc>${OLD}/sitemaps/cities.xml</loc></sitemapindex>`);
    fs.writeFileSync(path.join(source, "sitemaps/cities.xml"), `<urlset><![CDATA[<loc>${OLD}/city/</loc>]]></urlset>`);
    assert.throws(() => prepareWetBulbWatchAssets({ sourceDir: source, outputDir: target }), /CDATA.*sitemap/i);
    assert.ok(!fs.existsSync(target));
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test("preview rejects foreign sitemap URLs with XML-valid whitespace in closing loc tags", () => {
  const temp = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), "wetbulbwatch-whitespace-loc-"));
  try {
    const source = path.join(temp, "source");
    const target = path.join(temp, "preview");
    fs.mkdirSync(path.join(source, "sitemaps"), { recursive: true });
    fs.writeFileSync(path.join(source, "robots.txt"), `Sitemap: ${OLD}/sitemap.xml`);
    fs.writeFileSync(path.join(source, "sitemaps/present.xml"), `<urlset><loc>${OLD}/city/</loc></urlset>`);
    fs.writeFileSync(path.join(source, "sitemap.xml"), `<sitemapindex><loc>${OLD}/sitemaps/present.xml</loc><loc>https://other.example/sitemaps/foreign.xml</loc ></sitemapindex>`);
    assert.throws(() => prepareWetBulbWatchAssets({ sourceDir: source, outputDir: target }), /unexpected sitemap index URL/i);
    assert.ok(!fs.existsSync(target));
    fs.writeFileSync(path.join(source, "sitemap.xml"), `<sitemapindex><loc>${OLD}/sitemaps/present.xml</loc></sitemapindex>`);
    fs.writeFileSync(path.join(source, "sitemaps/present.xml"), `<urlset><loc>${OLD}/city/</loc><loc>https://other.example/foreign/</loc ></urlset>`);
    assert.throws(() => prepareWetBulbWatchAssets({ sourceDir: source, outputDir: target }), /unexpected sitemap member URL/i);
    assert.ok(!fs.existsSync(target));
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test("preview rejects attributed loc elements that evade the sitemap URL scan", () => {
  const temp = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), "wetbulbwatch-attributed-loc-"));
  try {
    const source = path.join(temp, "source");
    const target = path.join(temp, "preview");
    fs.mkdirSync(path.join(source, "sitemaps"), { recursive: true });
    fs.writeFileSync(path.join(source, "robots.txt"), `Sitemap: ${OLD}/sitemap.xml`);
    fs.writeFileSync(path.join(source, "sitemaps/present.xml"), `<urlset><loc>${OLD}/city/</loc></urlset>`);
    fs.writeFileSync(path.join(source, "sitemap.xml"), `<sitemapindex><loc>${OLD}/sitemaps/present.xml</loc><loc xmlns="urn:other">https://other.example/foreign.xml</loc></sitemapindex>`);
    assert.throws(() => prepareWetBulbWatchAssets({ sourceDir: source, outputDir: target }), /unvalidated sitemap loc/i);
    assert.ok(!fs.existsSync(target));
    fs.writeFileSync(path.join(source, "sitemap.xml"), `<sitemapindex><loc>${OLD}/sitemaps/present.xml</loc></sitemapindex>`);
    fs.writeFileSync(path.join(source, "sitemaps/present.xml"), `<urlset><loc>${OLD}/city/</loc><loc xmlns="urn:other">https://other.example/foreign/</loc></urlset>`);
    assert.throws(() => prepareWetBulbWatchAssets({ sourceDir: source, outputDir: target }), /unvalidated sitemap loc/i);
    assert.ok(!fs.existsSync(target));
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test("preview rejects duplicate page URLs across sitemap members before publication", () => {
  const temp = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), "wetbulbwatch-duplicate-page-"));
  try {
    const source = path.join(temp, "source");
    const target = path.join(temp, "preview");
    fs.mkdirSync(path.join(source, "sitemaps"), { recursive: true });
    fs.writeFileSync(path.join(source, "robots.txt"), `Sitemap: ${OLD}/sitemap.xml`);
    fs.writeFileSync(path.join(source, "sitemap.xml"), `<loc>${OLD}/sitemaps/first.xml</loc><loc>${OLD}/sitemaps/second.xml</loc>`);
    fs.writeFileSync(path.join(source, "sitemaps/first.xml"), `<loc>${OLD}/city/</loc>`);
    fs.writeFileSync(path.join(source, "sitemaps/second.xml"), `<loc>${OLD}/city/</loc>`);
    assert.throws(() => prepareWetBulbWatchAssets({ sourceDir: source, outputDir: target }), /duplicate sitemap page URL/i);
    assert.ok(!fs.existsSync(target));
    assert.ok(!fs.existsSync(`${target}.lock`));
    fs.writeFileSync(path.join(source, "sitemaps/second.xml"), `<loc>https://wetbulb35.com/city/</loc>`);
    assert.throws(() => prepareWetBulbWatchAssets({ sourceDir: source, outputDir: target }), /duplicate sitemap page URL/i);
    assert.ok(!fs.existsSync(target));
    fs.writeFileSync(path.join(source, "sitemaps/second.xml"), `<loc>${OLD}/other-city/</loc>`);
    assert.equal(prepareWetBulbWatchAssets({ sourceDir: source, outputDir: target }).sitemapMembers, 2);
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test("preview rejects sitemap page aliases that a browser resolves to the same URL", () => {
  const temp = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), "wetbulbwatch-normalized-page-"));
  try {
    const source = path.join(temp, "source");
    const target = path.join(temp, "preview");
    fs.mkdirSync(path.join(source, "sitemaps"), { recursive: true });
    fs.writeFileSync(path.join(source, "robots.txt"), `Sitemap: ${OLD}/sitemap.xml`);
    fs.writeFileSync(path.join(source, "sitemap.xml"), `<loc>${OLD}/sitemaps/cities.xml</loc>`);
    for (const alias of ["/other/../city/", "/other/%2e%2e/city/"]) {
      assert.equal(new URL(`${NEW}${alias}`).href, `${NEW}/city/`);
      fs.writeFileSync(path.join(source, "sitemaps/cities.xml"), `<loc>${OLD}/city/</loc><loc>${OLD}${alias}</loc>`);
      assert.throws(() => prepareWetBulbWatchAssets({ sourceDir: source, outputDir: target }), /noncanonical sitemap page URL/i);
      assert.ok(!fs.existsSync(target));
    }
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test("preview rejects a sitemap index or member with the wrong XML root", () => {
  const temp = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), "wetbulbwatch-wrong-root-"));
  try {
    const source = path.join(temp, "source");
    const target = path.join(temp, "preview");
    fs.mkdirSync(path.join(source, "sitemaps"), { recursive: true });
    fs.writeFileSync(path.join(source, "robots.txt"), `Sitemap: ${OLD}/sitemap.xml`);
    fs.writeFileSync(path.join(source, "sitemap.xml"), `<urlset><loc>${OLD}/sitemaps/cities.xml</loc></urlset>`);
    fs.writeFileSync(path.join(source, "sitemaps/cities.xml"), `<urlset><loc>${OLD}/city/</loc></urlset>`);
    assert.throws(() => prepareWetBulbWatchAssets({ sourceDir: source, outputDir: target }), /sitemap index.*root/i);
    assert.ok(!fs.existsSync(target));
    fs.writeFileSync(path.join(source, "sitemap.xml"), `<sitemapindex><loc>${OLD}/sitemaps/cities.xml</loc></sitemapindex>`);
    fs.writeFileSync(path.join(source, "sitemaps/cities.xml"), `<sitemapindex><loc>${OLD}/city/</loc></sitemapindex>`);
    assert.throws(() => prepareWetBulbWatchAssets({ sourceDir: source, outputDir: target }), /sitemap member.*root/i);
    assert.ok(!fs.existsSync(target));
    // A foreign XML root is not a legacy rootless loc fixture. Its loc text
    // must not masquerade as a valid index or member during preview creation.
    fs.writeFileSync(path.join(source, "sitemaps/cities.xml"), `<urlset><loc>${OLD}/city/</loc></urlset>`);
    fs.writeFileSync(path.join(source, "sitemap.xml"), `<feed><loc>${OLD}/sitemaps/cities.xml</loc></feed>`);
    assert.throws(() => prepareWetBulbWatchAssets({ sourceDir: source, outputDir: target }), /sitemap index.*root/i);
    assert.ok(!fs.existsSync(target));
    fs.writeFileSync(path.join(source, "sitemap.xml"), `<sitemapindex><loc>${OLD}/sitemaps/cities.xml</loc></sitemapindex>`);
    fs.writeFileSync(path.join(source, "sitemaps/cities.xml"), `<feed><loc>${OLD}/city/</loc></feed>`);
    assert.throws(() => prepareWetBulbWatchAssets({ sourceDir: source, outputDir: target }), /sitemap member.*root/i);
    assert.ok(!fs.existsSync(target));
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test("preview rejects a foreign sitemap namespace with valid-looking loc entries", () => {
  const temp = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), "wetbulbwatch-foreign-namespace-"));
  try {
    const source = path.join(temp, "source");
    const target = path.join(temp, "preview");
    fs.mkdirSync(path.join(source, "sitemaps"), { recursive: true });
    fs.writeFileSync(path.join(source, "robots.txt"), `Sitemap: ${OLD}/sitemap.xml`);
    const index = `<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><sitemap><loc>${OLD}/sitemaps/cities.xml</loc></sitemap></sitemapindex>`;
    const member = `<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>${OLD}/city/</loc></url></urlset>`;
    for (const name of ["sitemap.xml", "sitemaps/cities.xml"]) {
      fs.writeFileSync(path.join(source, "sitemap.xml"), index);
      fs.writeFileSync(path.join(source, "sitemaps/cities.xml"), member);
      const text = name === "sitemap.xml" ? index : member;
      fs.writeFileSync(path.join(source, name), text.replace("http://www.sitemaps.org/schemas/sitemap/0.9", "urn:foreign"));
      assert.throws(() => prepareWetBulbWatchAssets({ sourceDir: source, outputDir: target }), /sitemap.*namespace/i);
      assert.ok(!fs.existsSync(target));
    }
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test("preview rejects unclosed or multiple explicit sitemap roots", () => {
  const temp = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), "wetbulbwatch-root-closure-"));
  try {
    const source = path.join(temp, "source");
    const target = path.join(temp, "preview");
    fs.mkdirSync(path.join(source, "sitemaps"), { recursive: true });
    fs.writeFileSync(path.join(source, "robots.txt"), `Sitemap: ${OLD}/sitemap.xml`);
    const index = `<sitemapindex><sitemap><loc>${OLD}/sitemaps/cities.xml</loc></sitemap></sitemapindex>`;
    const member = `<urlset><url><loc>${OLD}/city/</loc></url></urlset>`;
    for (const [name, malformed] of [
      ["sitemap.xml", index.replace("</sitemapindex>", "")],
      ["sitemap.xml", `${index}<sitemapindex/>`],
      ["sitemaps/cities.xml", member.replace("</urlset>", "")],
      ["sitemaps/cities.xml", `${member}<urlset/>`],
    ]) {
      fs.writeFileSync(path.join(source, "sitemap.xml"), index);
      fs.writeFileSync(path.join(source, "sitemaps/cities.xml"), member);
      fs.writeFileSync(path.join(source, name), malformed);
      assert.throws(() => prepareWetBulbWatchAssets({ sourceDir: source, outputDir: target }), /sitemap.*root/i);
      assert.ok(!fs.existsSync(target));
    }
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test("preview rejects an unmatched loc tag after otherwise valid sitemap coverage", () => {
  const temp = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), "wetbulbwatch-unmatched-loc-"));
  try {
    const source = path.join(temp, "source");
    const target = path.join(temp, "preview");
    fs.mkdirSync(path.join(source, "sitemaps"), { recursive: true });
    fs.writeFileSync(path.join(source, "robots.txt"), `Sitemap: ${OLD}/sitemap.xml`);
    fs.writeFileSync(path.join(source, "sitemaps/cities.xml"), `<loc>${OLD}/city/</loc>`);
    for (const name of ["sitemap.xml", "sitemaps/cities.xml"]) {
      const valid = name === "sitemap.xml" ? `<loc>${OLD}/sitemaps/cities.xml</loc>` : `<loc>${OLD}/city/</loc>`;
      for (const suffix of ["<loc>https://foreign.example/", "</loc>"]) {
        fs.writeFileSync(path.join(source, name), `${valid}${suffix}`);
        assert.throws(() => prepareWetBulbWatchAssets({ sourceDir: source, outputDir: target }), /unmatched sitemap loc/i);
        assert.ok(!fs.existsSync(target));
      }
      fs.writeFileSync(path.join(source, name), valid);
    }
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test("preview rejects noncanonical sitemap paths even without a duplicate", () => {
  const temp = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), "wetbulbwatch-single-alias-"));
  try {
    const source = path.join(temp, "source");
    const target = path.join(temp, "preview");
    fs.mkdirSync(path.join(source, "sitemaps"), { recursive: true });
    fs.writeFileSync(path.join(source, "robots.txt"), `Sitemap: ${OLD}/sitemap.xml`);
    fs.writeFileSync(path.join(source, "sitemap.xml"), `<loc>${OLD}/sitemaps/cities.xml</loc>`);
    for (const alias of ["/other/../city/", "/other/%2e%2e/city/"]) {
      assert.equal(new URL(`${NEW}${alias}`).href, `${NEW}/city/`);
      fs.writeFileSync(path.join(source, "sitemaps/cities.xml"), `<loc>${OLD}${alias}</loc>`);
      assert.throws(() => prepareWetBulbWatchAssets({ sourceDir: source, outputDir: target }), /noncanonical sitemap page URL/i);
      assert.ok(!fs.existsSync(target));
    }
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test("preview rejects sitemap page URLs with query or fragment aliases", () => {
  const temp = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), "wetbulbwatch-page-alias-"));
  try {
    const source = path.join(temp, "source");
    const target = path.join(temp, "preview");
    fs.mkdirSync(path.join(source, "sitemaps"), { recursive: true });
    fs.writeFileSync(path.join(source, "robots.txt"), `Sitemap: ${OLD}/sitemap.xml`);
    fs.writeFileSync(path.join(source, "sitemap.xml"), `<loc>${OLD}/sitemaps/cities.xml</loc>`);
    for (const suffix of ["?ref=old", "#section"]) {
      fs.writeFileSync(path.join(source, "sitemaps/cities.xml"), `<loc>${OLD}/city/${suffix}</loc>`);
      assert.throws(() => prepareWetBulbWatchAssets({ sourceDir: source, outputDir: target }), /sitemap page URL.*query or fragment/i);
      assert.ok(!fs.existsSync(target));
      assert.ok(!fs.existsSync(`${target}.lock`));
    }
    fs.writeFileSync(path.join(source, "sitemaps/cities.xml"), `<loc>${OLD}/city/</loc>`);
    assert.equal(prepareWetBulbWatchAssets({ sourceDir: source, outputDir: target }).sitemapMembers, 1);
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test("preview rejects sitemap loc whitespace that conceals duplicate browser URLs", () => {
  const temp = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), "wetbulbwatch-loc-whitespace-"));
  try {
    const source = path.join(temp, "source");
    const target = path.join(temp, "preview");
    fs.mkdirSync(path.join(source, "sitemaps"), { recursive: true });
    fs.writeFileSync(path.join(source, "robots.txt"), `Sitemap: ${OLD}/sitemap.xml`);
    fs.writeFileSync(path.join(source, "sitemap.xml"), `<loc>${OLD}/sitemaps/cities.xml</loc>`);
    for (const suffix of [" ", "\n", "\t"]) {
      assert.equal(new URL(`${OLD}/city/${suffix}`).href, `${OLD}/city/`);
      fs.writeFileSync(path.join(source, "sitemaps/cities.xml"), `<loc>${OLD}/city/</loc><loc>${OLD}/city/${suffix}</loc>`);
      assert.throws(() => prepareWetBulbWatchAssets({ sourceDir: source, outputDir: target }), /whitespace.*sitemap loc/i);
      assert.ok(!fs.existsSync(target));
    }
    fs.writeFileSync(path.join(source, "sitemaps/cities.xml"), `<loc>${OLD}/city/</loc>`);
    fs.writeFileSync(path.join(source, "sitemap.xml"), `<loc>${OLD}/sitemaps/cities.xml </loc>`);
    assert.throws(() => prepareWetBulbWatchAssets({ sourceDir: source, outputDir: target }), /whitespace.*sitemap loc/i);
    assert.ok(!fs.existsSync(target));
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test("preview rejects entity-encoded sitemap URLs before host and alias validation", () => {
  const temp = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), "wetbulbwatch-encoded-loc-"));
  try {
    const source = path.join(temp, "source");
    const target = path.join(temp, "preview");
    fs.mkdirSync(path.join(source, "sitemaps"), { recursive: true });
    fs.writeFileSync(path.join(source, "robots.txt"), `Sitemap: ${OLD}/sitemap.xml`);
    fs.writeFileSync(path.join(source, "sitemap.xml"), `<loc>${OLD}/sitemaps/cities.xml</loc>`);
    for (const encoded of [`${OLD}/city/&amp;other`, `${OLD}/city/&#35;fragment`, `${OLD}/city/&#x3f;ref=old`]) {
      fs.writeFileSync(path.join(source, "sitemaps/cities.xml"), `<loc>${encoded}</loc>`);
      assert.throws(() => prepareWetBulbWatchAssets({ sourceDir: source, outputDir: target }), /entity.*sitemap loc/i);
      assert.ok(!fs.existsSync(target));
    }
    fs.writeFileSync(path.join(source, "sitemaps/cities.xml"), `<loc>${OLD}/city/</loc>`);
    fs.writeFileSync(path.join(source, "sitemap.xml"), `<loc>${OLD}/sitemaps/cities&#46;xml</loc>`);
    assert.throws(() => prepareWetBulbWatchAssets({ sourceDir: source, outputDir: target }), /entity.*sitemap loc/i);
    assert.ok(!fs.existsSync(target));
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test("preview preparation rejects foreign robots sitemap directives", () => {
  const temp = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), "wetbulbwatch-robots-origin-"));
  try {
    const source = path.join(temp, "source");
    const target = path.join(temp, "preview");
    fs.mkdirSync(path.join(source, "sitemaps"), { recursive: true });
    fs.writeFileSync(path.join(source, "sitemap.xml"), `<loc>${OLD}/sitemaps/present.xml</loc>`);
    fs.writeFileSync(path.join(source, "sitemaps/present.xml"), `<loc>${OLD}/</loc>`);
    fs.writeFileSync(path.join(source, "robots.txt"), `User-agent: *\nSitemap: ${OLD}/sitemap.xml\nSitemap: https://foreign.example/sitemap.xml\n`);
    assert.throws(() => prepareWetBulbWatchAssets({ sourceDir: source, outputDir: target }), /unexpected robots sitemap/i);
    assert.ok(!fs.existsSync(target));
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test("preview preparation rejects foreign page locs inside sitemap members", () => {
  const temp = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), "wetbulbwatch-foreign-page-"));
  try {
    const source = path.join(temp, "source");
    const target = path.join(temp, "preview");
    fs.mkdirSync(path.join(source, "sitemaps"), { recursive: true });
    fs.writeFileSync(path.join(source, "sitemap.xml"), `<sitemapindex><sitemap><loc>${OLD}/sitemaps/present.xml</loc></sitemap></sitemapindex>`);
    fs.writeFileSync(path.join(source, "sitemaps/present.xml"), `<urlset><url><loc>${OLD}/</loc></url><url><loc>https://other.example/foreign/</loc></url></urlset>`);
    fs.writeFileSync(path.join(source, "robots.txt"), `Sitemap: ${OLD}/sitemap.xml`);
    assert.throws(() => prepareWetBulbWatchAssets({ sourceDir: source, outputDir: target }), /unexpected sitemap member URL/i);
    assert.ok(!fs.existsSync(target));
    fs.writeFileSync(path.join(source, "sitemaps/present.xml"), `<urlset><!-- ${OLD}/mentioned-only/ --></urlset>`);
    assert.throws(() => prepareWetBulbWatchAssets({ sourceDir: source, outputDir: target }), /sitemap member missing page URLs/i);
    assert.ok(!fs.existsSync(target));
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test("unbound preview config reads isolated assets, never production worker-assets", () => {
  const config = fs.readFileSync(new URL("../wrangler.wetbulbwatch-preview.toml", import.meta.url), "utf8");
  assert.match(config, /^directory = "worker-assets-wetbulbwatch"$/m);
});
