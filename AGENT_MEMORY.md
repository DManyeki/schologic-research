# VeritasHE — Agent Memory & Architectural Decisions

> Living context file for AI agents and operators working on VeritasHE (the data research, verification, and self-hosting workbench backing **Schologic** — `https://schologic.org`).
> Last updated: 2026-12-03

---

## 1. Product Context & Downstream Consumer (`schologic.org`)

- **VeritasHE** maintains and verifies Kenya's Higher Education institution directory stored in Neon PostgreSQL (`public.institutions` + `public.institution_research_staging` + `public.source_evidence` + `public.research_runs`) and supplemented by 771+ local evidence dossiers under `data/evidence/institutions/<id>/dossier.json`.
- **Schologic (`https://schologic.org`)** consumes this Neon dataset to power its public **2,343-institution Kenya research directory** and full-width **Interactive 47-County Geographic Map of Kenya (`KenyaInteractiveMap`)**.
- **Exact Map Rendering Requirements observed on `schologic.org`**:
  - Each institution payload rendered by Schologic exposes `lat`, `lng`, `map_x`, `map_y`, `has_exact_geo`, `google_maps_url`, and `has_verified_maps_url`.
  - **Coordinates (`geo.lat`, `geo.lng`)** are projected into SVG map pins (`map_x`, `map_y`); if `lat`/`lng` are missing (`0, 0` / `has_exact_geo: false`), the institution **cannot be plotted as a dot** on the interactive map (`u.map_x !== 0 || u.map_y !== 0`).
  - **Google Maps URL (`geo.maps_url`)** powers the **"Open verified Google Maps location"** / **"Get directions on Google Maps"** actions.
  - Therefore, **`geo` is ONLY complete when BOTH `geo.maps_url` AND valid Kenya-bounded `geo.lat` + `geo.lng` (within county centroid bounds) are present.**

---

## 2. Authoritative Database Schema (`institutions.schema.json` + Lock Columns)

Source of truth: `/institutions.schema.json` (70 base columns on `public.institutions`) plus the dedicated lock migration.

### Target Columns in the Column-Scoped Geo & Logos Roadmap
1. **`geo` (`jsonb NOT NULL DEFAULT '{}'::jsonb`)**:
   - Contains `{ maps_url, place_id, plus_code, lat, lng, formatted_address, business_status, source_url, observed_at, lane, provider }`.
   - **`maps_url` is a nested key inside `geo`**, not a separate top-level database column.
   - Schema enums strictly enforced on write:
     - `geo.lane`: `"research" | "verification" | "sync" | "system"` (granular provider like `openstreetmap_nominatim` or `gemini_maps` is stored in `geo.provider`).
     - `geo.business_status`: lowercase `"operational" | "closed_temporarily" | "closed_permanently" | "unknown"`.
   - **Completeness Rule**:
     - `complete`: valid `geo.maps_url` AND valid Kenya-bounded `geo.lat`/`geo.lng` (`lat ∈ [-4.85, 5.25]`, `lng ∈ [33.85, 42.0]`, within county centroid radius).
     - `partial_no_coords`: `geo.maps_url` present, missing `lat`/`lng` (cannot plot on Schologic map; stays eligible for sync/research and cannot be locked).
     - `partial_no_maps_url`: `lat`/`lng` present, missing `geo.maps_url` (auto-upgradeable to attach Google Maps link).
     - `missing`: neither present.
2. **`location` (`text`)**:
   - Physical street, road, building, or campus locality (e.g., `"Along Kisumu-Busia Road, Maseno"`).
   - PostgreSQL constraint: `lower(btrim(location)) <> lower(btrim(county))` (never equal to the county name, never a raw Google Plus Code).
   - Sync rule: **never silently overwrite a clean canonical `location`**; only backfill empty or replace dirty values.
3. **`logo_url` (`text`)**:
   - Must point to a verified, self-hosted asset in the Neon Object Storage S3 bucket (returning HTTP 200 with an `image/*` Content-Type).

### Dedicated Column-Lock Schema (One-Time Neon SQL Migration)
PostgREST/Neon Auth sessions do not run DDL (`ALTER TABLE`), so this idempotent migration is run once in the Neon SQL Editor:
```sql
ALTER TABLE public.institutions
  ADD COLUMN IF NOT EXISTS locked_fields text[] NOT NULL DEFAULT '{}'::text[],
  ADD COLUMN IF NOT EXISTS column_state_jsonb jsonb NOT NULL DEFAULT '{}'::jsonb;

CREATE INDEX IF NOT EXISTS idx_institutions_locked_fields_gin
  ON public.institutions USING gin (locked_fields);
```
- **Invariant**: Once any column (`geo`, `location`, `logo_url`, etc.) is in `locked_fields`:
  - Stage 1 research skips it and strips it from flattened diffs.
  - Sync previews classify it as `"locked"` (skipped) and `/api/pipeline/sync-apply` refuses to overwrite it.
  - Deterministic & Gemini verification skip it, preserve its prior verdict in `verified_fields_jsonb`, and strip it from `target_fields`.
  - Only the explicit **Unlock** action in `2. Geo & Logos` (recording `unlocked_at` + `unlock_reason` in `column_state_jsonb` and `changelog_jsonb`) can reopen a locked column.
- **`changelog_jsonb` entries**: Always include schema-required `{ field, action, timestamp }` plus operator metadata.

---

## 3. Storage Bucket & Logo Self-Hosting Decisions

- **Provider**: Neon Object Storage (S3-compatible API), region `eu-central-1`, bucket name `logo`.
- **Server-Side Environment Variable Schema** (never exposed to browser UI):
  - `AWS_ENDPOINT_URL_S3` — Neon branch storage endpoint (`https://<branch>.storage.<cluster>.eu-central-1.aws.neon.tech`).
  - `AWS_ACCESS_KEY_ID` — Generated S3 credential key ID.
  - `AWS_SECRET_ACCESS_KEY` — Generated S3 credential secret.
  - `AWS_REGION` — `"eu-central-1"` (default).
  - `AWS_S3_BUCKET` — `"logo"` (auto-detected via endpoint path or `ListBuckets` if omitted).
  - `AWS_S3_PUBLIC_BASE_URL` — Optional CDN override; when blank, automatically derived as `${AWS_ENDPOINT_URL_S3}/${AWS_S3_BUCKET}` (e.g., `https://br-calm-cell-baqnin1a.storage.c-8.eu-central-1.aws.neon.tech/logo`).
- **Critical Neon Storage Constraints**:
  - **Path-style addressing (`forcePathStyle: true`) is mandatory** for `*.storage.*.aws.neon.tech` due to single-level wildcard TLS certificates.
  - **Bucket Access Level must be `public_read`** in the Neon console (new Neon buckets default to private and return HTTP 403 on public reads / live verification).
- **Logo Processing Standards**:
  - **Raster images (PNG/JPEG/WebP/GIF/ICO)**: Resized via `sharp` to fit within **512×512px** (`withoutEnlargement: true`), converted to **WebP** (`quality: 88`, `alphaQuality: 100`) preserving transparency.
  - **SVG vectors**: Preserved as `image/svg+xml` after strict XML sanitization (strips `<script>`, `<foreignObject>`, inline `on*` event handlers, and external/javascript URIs).
  - **Object Key & Caching**: Immutable content-hashed key `institutions/{institution_id}/logo-{sha256_10}.{webp|svg}` with `Cache-Control: public, max-age=31536000, immutable`.
  - **Security**: All remote logo fetches and website scrapes enforce DNS-resolved public-IP SSRF validation and an 8 MB download cap; known third-party directories and distance aggregators (`distancefromto.net`, `distancesfrom.com`, `kenyaplex.com`, `tvetnearme.com`, `yibuka.com`, etc.) are automatically rejected.

---

## 4. Approved 5-Phase Execution Workflow (`2. Geo & Logos` Tab)

1. **Phase 0 — Readiness & Lock Guard**: Verify Neon Auth session, lock column migration (`locked_fields`, `column_state_jsonb`), S3 bucket readiness, `COMMANDCODE_API_KEY` (plus optional `FIRECRAWL_API_KEY` / `TAVILY_API_KEY`), and `GEMINI_API_KEY`.
2. **Phase 1 — Staged & Dossier Sync (`staged_sync`)**:
   - Sync pre-existing and newly researched `geo` (`maps_url` + `lat`/`lng`) and safe empty/dirty `location` from Neon `institution_research_staging` and local `data/evidence/institutions/*/dossier.json`.
   - Independently validates every candidate source (Neon staging, local dossier, live research) against Kenya bounds, 47-county centroid radius, and Nominatim town-only detection.
   - **Multi-Candidate Ranking & Manual Selection**: Deduplicates overlapping pins (<0.15 km / same `place_id` / same `maps_url`), auto-selects only when a single complete `pass` candidate clearly wins, and flags unresolved ties as `MULTIPLE CANDIDATES` (excluded from bulk "Sync Top 50 Clean Passing"). Operators can inspect and manually pick a candidate via the inspector radio UI and save their selection to staging (`POST /api/geo-logo/select-candidate`) or commit directly to canonical `public.institutions`.
   - Supports direct single-row (**Re-Research Mismatch**) and batch (**Research Selected**, up to 20 rows) research right from `01 Staged & Dossier Sync`.
3. **Phase 2 — Column-Scoped Live Research (`needs_research` & `staged_sync`)**:
   - **Research Models**:
     - Default: **Command Code · `deepseek-v4.1-flash`**
     - Alternative 1: **Command Code · `stealth/glyph-cluster:free`**
     - Alternative 2: **Gemini · `gemini-4-hydrogen`** (native Google Maps grounding without `responseMimeType`/`responseSchema`, plus Google Search fallback when coords/logo are needed).
   - **Strict 1-Request Search Cap**: Command Code runs execute **at most ONE** external web search call per institution (Firecrawl when `FIRECRAWL_API_KEY` is configured, falling back to Tavily only if Firecrawl is absent or fails).
   - **Strict Column Scoping**: Server recomputes unlocked missing/mismatched fields among `geo`, `location`, and `logo_url` (`computeGeoLogoResearchTargets`), passes prior mismatch warnings and local dossier facts into the prompt, and skips locked or already clean/complete columns.
   - **Staging Persistence**: All live research outputs automatically upsert into `institution_research_staging` (preserving existing `research_data` keys and storing candidates, metadata, and grounding links under `research_data.geo_research`) and log an audit row in `research_runs`, making every researched institution immediately accessible from `01 Staged & Dossier Sync`.
4. **Phase 3 — Logo Fetch, Optimize & Self-Host (`logos`)**: Collect candidates from canonical row, Neon staging (including newly researched `proposed_logo_url`), local dossiers, live official-website scrape, or manual upload; preview optimized WebP/SVG on transparency checkerboard; upload to Neon S3 bucket and update `logo_url`.
5. **Phase 4 — Focused Verification & Permanent Locking (`verify_lock` -> `locked_archive`)**:
   - `geo`: Must pass county validation AND have **both** valid `maps_url` AND Kenya-bounded `lat`/`lng`.
   - `location`: Must be non-empty, no Plus Code, and distinct from `county`.
   - `logo_url`: Must be hosted on the configured bucket base URL AND respond with live HTTP 200 + image MIME.
   - Passing columns are merged into `verified_fields_jsonb`, appended to `locked_fields`, and removed from `target_fields`.

---

## 5. Current Operational State & Next Steps

- **Completed**:
  - All 5 phases implemented across backend (`server.ts`, `server/neonClient.ts`, `server/pipelineEngine.ts`, `server/geoLogoPipeline.ts`, `server/logoService.ts`, `server/researchRunner.ts`) and frontend (`GeoLogosView.tsx`, `TopBar.tsx`, `ConflictsSyncView.tsx`, `DiffWorkspace.tsx`, `App.tsx`, `dataParser.ts`).
  - Command Code (`deepseek-v4.1-flash` default, `stealth/glyph-cluster:free`) + Gemini (`gemini-4-hydrogen`) targeted Geo/Location/Logo research with strict 1-request Firecrawl/Tavily cap, automatic Neon staging upsert, direct research from `01 Staged & Dossier Sync`, and multi-candidate manual picker UI (`POST /api/geo-logo/select-candidate`).
  - Per-column coverage strip live in **2. Geo & Logos** tracking exact counts for `geo` (complete vs. partial / `maps_url` / `coords`), `location` (clean vs. filled / missing), `logo_url` (total vs. bucket-hosted / external), and permanently locked columns.
- **Remaining Operational Notes**:
  1. Sign in to Neon in **1. Connect & Queue** whenever running live writes or persisting research to `institution_research_staging`.
  2. Confirm `logo` bucket access level is `public_read` in Neon Object Storage if any live HTTP check returns 403.
  3. Ensure `COMMANDCODE_API_KEY` (plus `FIRECRAWL_API_KEY` or `TAVILY_API_KEY` for 1-request web search) and/or `GEMINI_API_KEY` are set in server secrets before running live research.
