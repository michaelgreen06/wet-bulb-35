#!/usr/bin/env node
/** Copy an existing renderer build into an isolated, unbound new-origin preview. */
import fs from "node:fs";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { robotsAllowPublicPages } from "./release-indexing-checks.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const OLD = "https://www.wetbulb35.com";
const OLD_APEX = "https://wetbulb35.com";
const NEW = "https://www.wetbulbwatch.com";

function withoutXmlComments(text) {
  const content = text.replace(/<!--[\s\S]*?-->/g, "");
  if (content.includes("<!--")) throw new Error("Unclosed sitemap XML comment");
  return content;
}

function assertSitemapKind(text, kind) {
  // Existing narrow fixtures omit the enclosing root; for built XML, a
  // member must not masquerade as an index (or vice versa) merely because
  // its loc values happen to match the expected URLs.
  const content = withoutXmlComments(text).replace(/^\uFEFF?\s*<\?xml\s+[^<>]*\?>/, "").trimStart();
  if (/<!DOCTYPE\b/i.test(content)) throw new Error("DOCTYPE in sitemap requires XML-aware validation");
  const root = content.match(/^<(sitemapindex|urlset)(?=[\s/>])([^>]*)>/);
  const label = kind === "sitemapindex" ? "index" : "member";
  // Legacy minimal fixtures begin directly with loc; an unrelated XML root
  // containing valid-looking locs is not a sitemap and must fail closed.
  if (!root) {
    if (/^<loc\s*>/.test(content)) return;
    throw new Error(`Wrong sitemap ${label} XML root`);
  }
  if (root[1] !== kind) throw new Error(`Wrong sitemap ${label} XML root: ${root[1]}`);
  // A loc under the opposite sitemap entry type is not a crawlable index
  // member/page, even when its URL otherwise passes our narrow loc scanner.
  const wrongEntry = kind === "sitemapindex" ? "url" : "sitemap";
  if (new RegExp(`<\\/?${wrongEntry}(?=[\\s/>])`, "i").test(content)) {
    throw new Error(`Wrong sitemap ${label} entry: ${wrongEntry}`);
  }
  // A foreign default namespace makes these same-named elements unrelated to
  // the sitemap protocol, even if their loc text looks like a valid URL.
  const namespace = root[2].match(/\bxmlns\s*=\s*(["'])(.*?)\1/);
  if (namespace && namespace[2] !== "http://www.sitemaps.org/schemas/sitemap/0.9") {
    throw new Error(`Wrong sitemap ${label} XML namespace`);
  }
  // When a root is present, require one complete envelope. The loc scanner
  // below is deliberately narrow; do not publish a visibly truncated or
  // concatenated sitemap merely because its loc entries still look valid.
  const roots = [...content.matchAll(/<\/?(?:sitemapindex|urlset)(?=[\s/>])[^>]*>/g)];
  if (roots.length !== 2 || roots[0][0].endsWith("/>") || roots[1][0] !== `</${kind}>` || !content.trimEnd().endsWith(`</${kind}>`)) {
    throw new Error(`Unclosed or multiple sitemap ${label} XML root`);
  }
}

function sitemapLocations(text) {
  const content = withoutXmlComments(text);
  // Internal DTD declarations can contain apparent <loc> markup that is not
  // a sitemap entry; external entities also make local validation unsafe.
  if (/<!DOCTYPE\b/i.test(content)) throw new Error("DOCTYPE in sitemap requires XML-aware validation");
  // An XML declaration at the beginning is expected in built sitemaps, but
  // other processing instructions can contain apparent <loc> markup as data.
  const withoutDeclaration = content.replace(/^\uFEFF?<\?xml\s+[^<>]*\?>/, "");
  if (withoutDeclaration.includes("<?")) throw new Error("Processing instruction in sitemap requires XML-aware validation");
  // CDATA treats apparent <loc> markup as text, not sitemap entries. This
  // narrow scanner cannot distinguish its contents from real URL elements.
  if (content.includes("<![CDATA[")) throw new Error("CDATA in sitemap requires XML-aware validation");
  // This narrow scanner does not parse XML attributes. Fail closed instead of
  // silently ignoring a loc that a crawler would still interpret.
  const openingTags = [...content.matchAll(/<loc(?=[\s/>])[^>]*>/g)];
  for (const tag of openingTags) {
    if (!/^<loc\s*>$/.test(tag[0])) throw new Error("Unvalidated sitemap loc element");
  }
  const matched = [...content.matchAll(/<loc\s*>([^<]*)<\/loc\s*>/g)];
  if (matched.length !== openingTags.length || matched.length !== [...content.matchAll(/<\/loc\s*>/g)].length) {
    throw new Error("Unmatched sitemap loc element requires XML-aware validation");
  }
  return matched.map((match) => {
    // XML entities alter the crawler-visible URL (including its host and
    // delimiters). This narrow scanner cannot validate the decoded value.
    if (match[1].includes("&")) throw new Error("Entity in sitemap loc requires XML-aware validation");
    // WHATWG URL parsing drops trailing spaces and ASCII newlines/tabs, which
    // otherwise bypass exact duplicate detection and change the indexed URL.
    if (/\s/.test(match[1])) throw new Error("Whitespace in sitemap loc requires URL normalization review");
    return match[1];
  });
}

export function prepareWetBulbWatchAssets({
  sourceDir = path.join(root, "worker-assets"),
  outputDir = path.join(root, "worker-assets-wetbulbwatch"),
} = {}) {
  const source = path.resolve(sourceDir);
  const output = path.resolve(outputDir);
  // Resolve the output parent before staging: an alias to a directory inside
  // source would otherwise place temporary copies inside the source tree.
  const realSource = fs.realpathSync(source);
  const realOutput = path.join(fs.realpathSync(path.dirname(output)), path.basename(output));
  if (realOutput === realSource || realOutput.startsWith(`${realSource}${path.sep}`) || realSource.startsWith(`${realOutput}${path.sep}`)) {
    throw new Error("Preview output must be separate from the source assets");
  }
  // existsSync follows symlinks and misses a dangling output link. Refuse any
  // existing directory entry before copying hundreds of megabytes of assets.
  try {
    fs.lstatSync(output);
    throw new Error(`Preview output already exists: ${output}`);
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  // A copied symlink can bypass the text scan or point outside the build tree.
  // FIFOs/devices/sockets are not renderer assets and may block a copy/read.
  function assertRegularAssets(file, base = file, inventory = new Map()) {
    const stat = fs.lstatSync(file);
    const relative = path.relative(base, file);
    if (stat.isSymbolicLink()) throw new Error(`Symlink in copied assets: ${relative || "."}`);
    if (stat.isDirectory()) {
      if (relative) inventory.set(`${relative}/`, null);
      for (const entry of fs.readdirSync(file)) assertRegularAssets(path.join(file, entry), base, inventory);
    } else if (!stat.isFile()) {
      throw new Error(`Unsupported asset entry: ${relative || "."}`);
    } else {
      inventory.set(relative, createHash("sha256").update(fs.readFileSync(file)).digest("hex"));
    }
    return inventory;
  }
  const sourceInventory = assertRegularAssets(source);
  const index = path.join(source, "sitemap.xml");
  const robots = path.join(source, "robots.txt");
  const members = path.join(source, "sitemaps");
  if (![index, robots, members].every((entry) => fs.existsSync(entry)) || !fs.statSync(members).isDirectory()) {
    throw new Error("Source assets missing sitemap.xml, sitemaps/, or robots.txt; build renderer assets first");
  }
  const names = fs.readdirSync(members).filter((name) => name.endsWith(".xml"));
  if (!names.length) throw new Error("Source assets missing sitemap members");
  const indexText = fs.readFileSync(index, "utf8");
  const robotsText = fs.readFileSync(robots, "utf8");
  if (![OLD, OLD_APEX].some((origin) => indexText.includes(`${origin}/sitemaps/`))) {
    throw new Error("Source sitemap or robots missing expected old origin");
  }
  let hasOldRobotsSitemap = false;
  for (const line of robotsText.split(/\r?\n/)) {
    const directive = line.match(/^\s*Sitemap\s*:(.*)$/i);
    if (!directive) continue;
    if (![`${OLD}/sitemap.xml`, `${OLD_APEX}/sitemap.xml`].includes(directive[1].trim())) {
      throw new Error(`Unexpected robots sitemap: ${directive[1].trim()}`);
    }
    hasOldRobotsSitemap = true;
  }
  if (!hasOldRobotsSitemap) throw new Error("Source robots missing expected old sitemap directive");
  if (!robotsAllowPublicPages(robotsText, ["/", "/wetbulb-temperature/", "/wetbulb-temperature/united-states/texas/houston/", "/sitemap.xml", `/sitemaps/${names[0]}`])) {
    throw new Error("Source robots blocks public pages or sitemaps");
  }
  const memberNames = new Set(names);
  assertSitemapKind(indexText, "sitemapindex");
  const validatedSitemaps = new Map([["sitemap.xml", indexText], ["robots.txt", robotsText]]);
  const indexedNames = new Set();
  for (const url of sitemapLocations(indexText)) {
    const prefix = [`${OLD}/sitemaps/`, `${OLD_APEX}/sitemaps/`].find((origin) => url.startsWith(origin));
    if (!prefix) throw new Error(`Unexpected sitemap index URL: ${url}`);
    const name = url.slice(prefix.length);
    if (!memberNames.has(name)) throw new Error(`Missing sitemap member referenced by index: ${name}`);
    if (indexedNames.has(name)) throw new Error(`Duplicate sitemap index member: ${name}`);
    indexedNames.add(name);
  }
  const pageUrls = new Set();
  for (const name of names) {
    if (!indexedNames.has(name)) throw new Error(`Sitemap index missing ${name}`);
    const memberText = fs.readFileSync(path.join(members, name), "utf8");
    assertSitemapKind(memberText, "urlset");
    validatedSitemaps.set(`sitemaps/${name}`, memberText);
    const locations = sitemapLocations(memberText);
    if (!locations.length) throw new Error(`Sitemap member missing page URLs: ${name}`);
    for (const location of locations) {
      if (!location.startsWith(`${OLD}/`) && !location.startsWith(`${OLD_APEX}/`)) {
        throw new Error(`Unexpected sitemap member URL in ${name}: ${location}`);
      }
      // Sitemap entries should identify canonical pages, not query or
      // fragment aliases that might survive a host-only migration.
      if (/[?#]/.test(location)) throw new Error(`Sitemap page URL has query or fragment in ${name}: ${location}`);
      // Apex and www collapse to one origin; WHATWG URL parsing also resolves
      // dot segments (including percent-encoded dots) before browser navigation.
      const migrated = location.replace(OLD, NEW).replace(OLD_APEX, NEW);
      const browserUrl = new URL(migrated).href;
      // A single dot-segment alias is also unsafe: the crawler would index a
      // different route from the one written into the migrated sitemap.
      if (browserUrl !== migrated) throw new Error(`Noncanonical sitemap page URL in ${name}: ${migrated}`);
      if (pageUrls.has(browserUrl)) throw new Error(`Duplicate sitemap page URL in ${name}: ${migrated}`);
      pageUrls.add(browserUrl);
    }
  }
  // After existing URL/coverage diagnostics, refuse an apparently complete
  // sitemap that places locs directly under its root instead of in entries.
  // Minimal rootless test fixtures remain supported; built XML has a root.
  function assertWrappedLocations(text, kind) {
    const content = withoutXmlComments(text);
    if (!new RegExp(`^\\s*(?:<\\?xml\\s+[^<>]*\\?>\\s*)?<${kind}(?=[\\s/>])`).test(content)) return;
    const entry = kind === "sitemapindex" ? "sitemap" : "url";
    const wrapped = new RegExp(`<${entry}(?=[\\s/>])[^>]*>[\\s\\S]*?<\\/${entry}\\s*>`, "g");
    if (/<loc(?=[\s/>])/.test(content.replace(wrapped, ""))) {
      throw new Error(`Unwrapped sitemap ${kind === "sitemapindex" ? "index" : "member"} loc`);
    }
  }
  assertWrappedLocations(indexText, "sitemapindex");
  for (const name of names) assertWrappedLocations(validatedSitemaps.get(`sitemaps/${name}`), "urlset");
  // Copied app assets are not rewritten: an absolute old-host URL here would
  // quietly route preview visitors back to the old service.
  const textAsset = /\.(?:m?js|css|json|map|svg|html?|xhtml|txt|xml|webmanifest)$/i;
  // URL userinfo (including multiple @ signs) still navigates to the old hostname.
  const oldHostLink = /(?:https?:)?\/\/(?:[^\s/?#"'`<>]+@)?(?:www\.)?wetbulb35\.com\.?(?::\d{1,5})?(?=[/?#"'`\s<)]|$)/i;
  function checkCopiedAssets(dir, base) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const file = path.join(dir, entry.name);
      const relative = path.relative(base, file);
      if (entry.isDirectory()) {
        checkCopiedAssets(file, base);
      } else if (entry.isFile() && relative !== "sitemap.xml" && relative !== "robots.txt" && !(path.dirname(relative) === "sitemaps" && memberNames.has(entry.name)) && textAsset.test(entry.name)) {
        const text = fs.readFileSync(file, "utf8");
        // JSON and bundled JS can encode ASCII hostname letters/digits as well
        // as punctuation. Percent-encoded ASCII is decoded by URL parsers too.
        const decodedUrl = text.replace(/\\(?:u00|x)([0-7][0-9a-f])/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16)))
          .replaceAll("\\/", "/")
          .replace(/%([0-7][0-9a-f])/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16)));
        // HTML attribute entities resolve before navigation, including numeric
        // references without a semicolon; decode only ASCII URL host characters.
        const htmlUrl = decodedUrl.replace(/&(?:#(?:x([0-9a-f]+)|([0-9]+));?|(sol|period|colon);)/gi,
          (match, hex, decimal, named) => {
            const code = hex ? parseInt(hex, 16) : decimal ? parseInt(decimal, 10) : null;
            if (code !== null && code <= 127) {
              const character = String.fromCharCode(code);
              if (/[a-z0-9./:]/i.test(character)) return character;
            }
            return named?.toLowerCase() === "sol" ? "/"
              : named?.toLowerCase() === "period" ? "."
              : named?.toLowerCase() === "colon" ? ":" : match;
          });
        // WHATWG URL hostname parsing folds fullwidth ASCII as well as these
        // Unicode separators. Scan the compatibility-normalized text too.
        if (oldHostLink.test(htmlUrl.normalize("NFKC").replace(/[．。｡]/g, "."))) {
          throw new Error(`Old-host URL in copied asset: ${relative}`);
        }
      }
    }
  }
  // Exclusive directory creation serializes this script's publishers without
  // exposing partially copied output. A stale lock fails closed for inspection.
  const lock = `${output}.lock`;
  try {
    fs.mkdirSync(lock);
  } catch (error) {
    if (error.code === "EEXIST") throw new Error(`Preview publication in progress: ${lock}`);
    throw error;
  }
  let staging;
  try {
    staging = fs.mkdtempSync(path.join(path.dirname(output), ".wetbulbwatch-preview-"));
    fs.cpSync(source, staging, { recursive: true });
    const stagedInventory = assertRegularAssets(staging);
    // A mutable source build may gain a new member while copying. Only the
    // validated, indexed member inventory is allowed in the published tree.
    const stagedNames = fs.readdirSync(path.join(staging, "sitemaps"))
      .filter((name) => name.endsWith(".xml"));
    if (stagedNames.length !== memberNames.size || stagedNames.some((name) => !memberNames.has(name))) {
      throw new Error("Sitemap member inventory changed during copy");
    }
    // Refuse a mixed renderer build, including added/removed non-sitemap
    // assets or directories. Matching names alone do not prove immutable bytes.
    if (stagedInventory.size !== sourceInventory.size || [...stagedInventory.keys()].some((entry) => !sourceInventory.has(entry))) {
      throw new Error("Asset inventory changed during copy");
    }
    // Check the actual copied bytes, not source bytes that may change during
    // copying. A late old-host link must not appear in the published preview.
    checkCopiedAssets(staging, staging);
    for (const [file, validated] of validatedSitemaps) {
      if (fs.readFileSync(path.join(staging, file), "utf8") !== validated) {
        throw new Error(`Validated sitemap or robots changed during copy: ${file}`);
      }
    }
    for (const [entry, digest] of stagedInventory) {
      if (digest !== sourceInventory.get(entry)) throw new Error(`Asset bytes changed during copy: ${entry}`);
    }
    for (const [file, validated] of validatedSitemaps) {
      fs.writeFileSync(path.join(staging, file), validated.replaceAll(OLD, NEW).replaceAll(OLD_APEX, NEW));
    }
    // Recheck after rewriting: a concurrent writer could modify a copied
    // asset between the first hash comparison and publication.
    const finalInventory = assertRegularAssets(staging);
    if (finalInventory.size !== stagedInventory.size) throw new Error("Asset inventory changed before publication");
    for (const [entry, digest] of finalInventory) {
      const validated = validatedSitemaps.get(entry);
      const expected = validated === undefined ? stagedInventory.get(entry)
        : createHash("sha256").update(validated.replaceAll(OLD, NEW).replaceAll(OLD_APEX, NEW)).digest("hex");
      if (digest !== expected) throw new Error(`Asset bytes changed before publication: ${entry}`);
    }
    // The staged copy may be internally coherent even if another build process
    // changed the source after copying. Require the original input inventory to
    // remain stable as well; this is still not an immutable filesystem snapshot.
    const finalSourceInventory = assertRegularAssets(source);
    if (finalSourceInventory.size !== sourceInventory.size || [...finalSourceInventory.keys()].some((entry) => !sourceInventory.has(entry))) {
      throw new Error("Source asset inventory changed before publication");
    }
    for (const [entry, digest] of finalSourceInventory) {
      if (digest !== sourceInventory.get(entry)) throw new Error(`Source asset bytes changed before publication: ${entry}`);
    }
    // A long asset copy leaves time for a non-cooperating process to create the
    // target. This guard catches that arrival, but cannot make rename no-replace
    // against writers that do not honor the adjacent lock.
    try {
      fs.lstatSync(output);
      throw new Error(`Preview output already exists: ${output}`);
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
    // renameSync replaces a competing empty directory after the check above.
    // Linux renameat2(RENAME_NOREPLACE) makes that final claim atomic; never
    // fall back to an overwrite-capable rename when the kernel lacks it.
    try {
      execFileSync("python3", [path.join(root, "scripts/rename-directory-no-replace.py"), staging, output]);
    } catch (error) {
      if (error.status === 17) throw new Error(`Preview output already exists: ${output}`);
      throw error;
    }
  } finally {
    if (staging && fs.existsSync(staging)) fs.rmSync(staging, { recursive: true, force: true });
    fs.rmdirSync(lock);
  }
  return { output, sitemapMembers: names.length };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  console.log(JSON.stringify(prepareWetBulbWatchAssets()));
}
