This repository includes a legacy [Next.js](https://nextjs.org) application, but Vercel hosting was retired. The live public site is served by Cloudflare Workers (`wetbulb35-weather-production` on `www.wetbulb35.com`, `wetbulb35-apex-redirect` on the apex). The `app/` and Vercel build instructions below are historical, not a production release path. The current Hono renderer is in `workers/hono-page-renderer.mjs` and `lib/page-renderer.mjs`.

For the proposed WetBulbWatch domain, use `docs/wetbulbwatch-cutover-plan.md` for the current API-preserving release design and `docs/wetbulbwatch-migration-checklist.md` for the older unbound preview steps. Production deployment and domain cutover require separate approval, production-equivalent parity, and a verified external-persistence restore path; do not attach either domain from the unbound local preview.

## Unbound Cloudflare Worker migration preview

For a local, static new-origin preview, follow the build and test steps in `docs/wetbulbwatch-migration-checklist.md` using `wrangler.wetbulbwatch-preview.toml`. The unbound Cloudflare Worker migration preview is not production-equivalent: weather, hotspot APIs and persistence are deliberately absent. Do not use it as release authorization.

## Legacy Next.js development

The following `npm run dev` command starts the legacy Next app, not the live Cloudflare Worker. For legacy UI development, run the development server:

```bash
npm run dev
# or
yarn dev
# or
pnpm dev
# or
bun dev
```

Open [http://localhost:3000](http://localhost:3000) with your browser to see the result.

You can start editing the page by modifying `app/page.tsx`. The page auto-updates as you edit the file.

This project uses [`next/font`](https://nextjs.org/docs/app/building-your-application/optimizing/fonts) to automatically optimize and load [Geist](https://vercel.com/font), a new font family for Vercel.

## Learn More

To learn more about Next.js, take a look at the following resources:

- [Next.js Documentation](https://nextjs.org/docs) - learn about Next.js features and API.
- [Learn Next.js](https://nextjs.org/learn) - an interactive Next.js tutorial.

You can check out [the Next.js GitHub repository](https://github.com/vercel/next.js) - your feedback and contributions are welcome!

## Sitemap Generation

This project uses a static sitemap generation system that creates XML sitemap files which are committed to the repository. Since generating sitemaps for all locations is time-consuming and the location data rarely changes, this approach allows for efficient builds while ensuring search engines can discover all pages.

### Sitemap Files

The following sitemap files are included in the repository:

- `public/sitemap.xml` - The main sitemap index that references all other sitemaps
- `public/sitemaps/sitemap-main.xml` - Contains URLs for the main pages of the site
- `public/sitemaps/sitemap-categories.xml` - Contains URLs for country and state/province pages
- `public/sitemaps/sitemap-country-*.xml` - Contains URLs for city pages, one file per country

### Updating Sitemaps

If you add new locations or need to update the sitemaps for any reason, run:

```bash
npm run generate-sitemaps
```

This will create all sitemap files in the `public/sitemaps` directory. Generation defaults to the old origin; an isolated new-origin candidate requires explicit configuration and review under the migration checklist. Do not regenerate the committed old-host sitemap tree as a shortcut to deployment.

## Retired Vercel build notes (historical only)

The retired Vercel build used `npm run vercel-build`, which wrote the deployment with the Build Output API in `.vercel/output`. The current public Cloudflare Worker is not deployed by this command.

The retired `vercel.json` build used this skip check for changes that could not affect its output:

```bash
node scripts/should-ignore-vercel-build.mjs
```

That legacy script compared the current commit to `VERCEL_GIT_PREVIOUS_SHA`, the last successful Vercel deployment SHA, and skipped builds when deployment inputs were unchanged. `FORCE_VERCEL_BUILD=1` was a bypass for the retired pipeline, not a way to deploy the current Cloudflare Worker.

## Popular-40 climate context pilot

`data/popular-40-enrichment.v1.json` is the only committed enrichment artifact. It contains a sanitized, versioned record for the 40 existing Popular-city routes: reviewed GeoNames ID/timezone/elevation, Beck v3 Köppen-Geiger center class and 3×3 modal share, and NASA POWER 1991–2020 `T2MWET` monthly means and peak months. It is loaded by the shared static and Worker renderer; no page reads a database or calls an enrichment API at runtime.

The raw GeoNames archive, Beck raster/archive, NASA JSON responses, source lock, and local extraction directories are private inputs and must remain outside Git. Regeneration is deliberately explicit: use the pinned `scripts/enrichment-requirements.txt` environment and run `scripts/generate-popular-40-enrichment.py` with `--geonames`, `--beck-zip`, `--raster`, `--legend`, and `--nasa-dir` paths. The generator verifies every archive, extracted file, identity coordinate, NASA request coordinate, and NASA response checksum; it then rewrites only the derived JSON. Run `npm run test:popular-40-enrichment` afterward.

The rendered monthly values are modeled NASA POWER climatological means in local solar time, not station observations or records; they are coarse-grid estimates. The Beck raster has no confidence raster, so the pilot reports only center and 3×3 modal agreement. This pilot does not change directory ordering, route identity, sitemap URLs, or sitemap `lastmod` values.

## Isolated Hono renderer staging

`workers/hono-page-renderer.mjs` is a static HTML/UX renderer for the isolated Workers staging candidate. Successful recognized `GET` HTML responses use a separate, schema-validated Cache API envelope: 24 hours fresh plus 7 days stale with an explicit 8-day internal storage TTL. Browser HTML deliberately keeps the captured parity header `Cache-Control: public, max-age=0, must-revalidate`; it is reconstructed from, and never stored as, the internal envelope. The Cloudflare `CF_VERSION_METADATA.id` binding prefixes the internal namespace, so each deployed Worker version is automatically isolated; if that identity is unavailable, HTML still renders but is not cached. The deterministic fallback is injectable only by local/unit-test construction. The non-deployed weather-edge candidate is configured separately in `wrangler.weather-staging.toml`: it binds one global `WeatherGate` Durable Object and intentionally has no `OPENWEATHER_API_KEY`, so `/api/weather` fails closed in local/staging verification. Browser weather responses remain private/no-store while internal weather Cache API/DO envelopes use the approved initial 300-second fresh, 600-second stale, and 5-second timeout values. The approved initial global ceiling is 100 reserved provider attempts per UTC day. `npm run dry-run:weather-edge` packages only this isolated configuration and does not deploy it. Local Wrangler verifies browser behavior, but Cache API residency remains a post-deployment Cloudflare validation because Cache API contents are colo-local.
