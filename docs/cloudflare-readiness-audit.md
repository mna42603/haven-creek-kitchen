# Farm Kitchen — independent code and migration readiness audit

Date: 2026-12-07. Reviewed public snapshot baf305bc5a3f592c364f311cf604c0e35801c9fe; sampled private canonical schema and selected matching records. This is a source/data audit, not live browser, penetration, Cloudflare deployment or recipe cooking certification.

## Executive decision

GO for M0 development branch and public-content-only static mirror after publication inventory approval. NO GO for shared authoritative shopping/data import/cutover until P0 defects and migration gates pass. Preserve ongoing UI/artwork work; no framework rewrite required. No infrastructure provisioned.

## Verified baseline

- 123 recipes, 55 explicit drafts, 57 explicit reviewed, 11 missing status treated as ready by legacy predicate. 68 currently plannable. 852 ingredient rows in those 68; 563 lack canonical ingredient names, 588 lack quantity_text (some legitimately unmeasured); 9 parent rows have shopping_components.
- All 68 plannable recipes pass exact text/group curated step-map guard. Five unmatched across three recipes. Mapping completeness is not shopping readiness or kitchen testing.
- All three existing test scripts exercised in JS harness with equivalent fs/vm/assert adapters against fetched repository files: 14 ingredient, 1,238 step, 12 meal-choice assertions (1,264 total). Not a native Node/CI run. Additional source syntax checks and targeted calculator probes performed. No missing literal HTML src/href paths or 51 distinct image references in repo tree; no browser rendering or image-content QA.
- 123 review metadata records match catalog IDs; 60 have questions, 90 questions total. Public review-data.json includes draft directions/questions; review explicit publication authorization, not merely absence of original photos.
- One main branch, no open PRs at audit; no Wrangler config, package/lockfile, CI workflow, Worker API, migrations, or export bundle implementation found. Cloudflare roadmap only.

## P0 — resolve before shared authoritative data

| ID | Finding and evidence | Required correction / acceptance | Track |
|---|---|---|---|
| A01 | Canonical archive drift: private schema does not support shopping_components; sampled Shepherd's Pie still 3 combined rows; English Muffins lack component breakdown. | Reconcile reviewed changes in private archive, preserve original text/source/notes, validate schema; deterministic approved public export; compare normalized IDs/ingredient/step revisions and test no regressions. Never copy private fields into public export. | #6, #9 |
| A02 | 563 unstructured names, 588 missing quantities. Scanner recipe() exports raw text rows; review canFinish checks presence/answers, not structured data. | Shared schema/validator across scan/manual/import/review/export; separate saved draft, family review, cooking-ready and shopping-ready; allow explicit unknown/manual quantities, block unreviewed compounds and incomplete variants from promotion. No invented amounts. | #6 |
| A03 | shoppingIngredients hard-codes two recipe exceptions; Pop-Tarts include both flavor fillings/glazes; apple pie lists prepared crumb topping as purchase in addition to its components. Sandwich bread returns only a manual warning, no actionable quantities; shrimp defaults prepared Cajun blend only. | Model per-plan-item variant IDs and component dependencies; require selection for mutually exclusive formulas; no parent/child duplication, no silent default; support separate selections for same recipe in same week. Test Pop-Tarts, apple pie, sandwich bread, shrimp, English Muffins 1x/2x. | #6, #9 |
| A04 | ready() and MealChoices.find accept any status other than draft (11 missing); calc() resolves saved IDs without ready filter; KitchenTotals.analyze accepts a draft passed directly (probe produces purchase row). | Migrate 11 known legacy records via explicit verified status; fail closed on unknown/draft/unapproved status at planner, calculator, import and API boundaries. Preserve existing invalid entries visibly as blocked for review, never silently delete. | #6, #9 |
| A05 | kitchen.js save() catches errors silently; startup catch silently resets defaults and render/calc can write again. Review event saves detect failure but data is browser-local; multiple tabs/devices need conflict detection. | Versioned validated local load, quarantine malformed records, recovery export before overwrite, visible unsaved/error state, quota tests, operation IDs/revision-aware persistence and transactional import. No successful-save UI after failed write. | #9, #4 |
| A06 | Current public build serves from repository root; review-data includes draft directions/questions, public recipe JSON includes family attributions/stories. No production allowlist or authorization proof for all public fields. | Owner approves field-level publication inventory; private review/scan data never deployed as static assets. Split public approved projection from private API; test anonymous access by direct URL and all hostnames. Do not silently expose more content during mirror. | #7, #8 |
| A07 | OCR loads third-party CDN script/worker/WASM/language files in origin with local family records. On-device OCR does not eliminate third-party script trust. | Pin and self-host vetted OCR dependencies/model assets for private deployment, constrain CSP/connect/worker sources, test OCR compatibility and failure. Do not persist credentials in browser storage. Manual capture fallback. | #7, #8 |
| A08 | Original scans selected in browser are not durable in IndexedDB; recipe photo store contains resized WebP derivatives, not source originals. | Inventory and distinguish originals vs derivatives vs missing originals; export actual persisted blobs and metadata/hash, prompt collection of source images separately. Private upload receipt and retry; never report a missing original backed up. | #9, #10 |

## P1 — improve before family pilot

- Pantry suggestions currently compare raw names/text with exact typed strings, ignore shopping_components and quantities. Reuse same normalized purchasing projection, variants and units as shopping. Avoid false "have enough" claims. Distinguish pantry on-hand vs per-week shopping coverage, and keep pantry stock consistent across weeks. (#4/#9)
- Alternatives in KitchenTotals.choices are global by ingredient label, not per recipe/meal item. Preserve independent choices and distinguish prepared vs homemade; canonical units and IDs, compatible dimensions, manual ranges with original text, no inferred density. (#6)
- Manual rows merge by name/dimension even for distinct quantities/text; compact shopping text loses detail on multi-contribution rows. Surface all unresolved amounts, recipe/batch provenance and duplicate coverage checks. (#6)
- Scanner JSON export ID is title slug (possible collisions); local review event creation uses separate identity. Stable UUID/canonical ID mapping, duplicate review, versioned source line refs. Existing review import has useful conflict detection, but validates only limited event shape and self-entered actors are not trusted identities. Validate envelopes, chain, counts, size and auth; atomic import and conflicts. (#9)
- Ingredient links are positional indices guarded by exact ingredient text/group. Any normalization invalidates curated maps. Use stable ingredient/step IDs, regenerate or reapprove maps with data changes; rerun full catalog checks. Do not confuse links with quantity per step. (#6)
- CSS layers and responsive dialogs need actual browser testing; retain art direction. Test 320px portrait, landscape phone, tablet, wall display, 200% text scaling, keyboard, focus, overflow, printing, image loading, reduced motion. (#3/#4/#5/#7)
- Existing meal filter is category-based suggestion; allow explicit multi-meal metadata, show-all escape hatch and correct existing plans. (#4)
- Image assets exist, but matching dish/rights/quality, photo object URL lifetime and cache/version invalidation need real browser checks. Preserve family photo precedence. (#1/#7)

## Migration plan review and amendments

M0–M1: build explicit allowlist for both hosting paths or keep public docs/tools out of artifact; validate output file paths and field-level JSON projection. Add CI required checks and documented manual approval if branch protection not available. Native Node tests, deterministic full-catalog schema/variant tests and browser smoke tests (at least load each page, plan/save/reload, review/export, print). No secrets in preview builds; check root, route handling, 404, content types, cache/version consistency, deployment inventory. Separate staging Worker or genuinely isolated previews; a version URL is not isolation. Pin Wrangler and use the actual current Cloudflare preview build command, not assumptions. Verify dashboard and all alternate URLs.

M2: keep private content out of static assets. Cloudflare default static asset routing may bypass Worker logic; if a protected route serves assets, use appropriate run_worker_first and/or Access at the hostname boundary, verify anonymous requests to API, static JSON, media, preview, version and workers.dev URLs. Disable unnecessary alternative routes. Versioned API authn/authz, strict tenant queries, membership roles, CSRF/origin, no-store private responses, schema validation, explicit concurrency/transaction semantics. D1 constraints, idempotency receipt + mutation committed atomically; R2 attachment staged/finalized with recovery/cleanup for failed cross-resource operations. Separate preview/staging DB/bucket, no production secrets in CI. Auth pilot only, not commercial identity.

M3: introduce app storage adapter between UI and local/backend state; explicit revision and immutable operation IDs; legacy key migration, per-device export manifest and re-import idempotency; validate/preview dry run before applying. Build import/export first against synthetic fixtures. Preserve old storage. Resolve per-week pantry vs shared household inventory semantics before API contract. Establish authoritative source/publish flow and #6 gates before enabling shared shopping. Shared data may be imported in staging for authorized tests only after privacy approval. No private archive as public asset.

M4: capture pre-cutover snapshot, rehearse restore to isolated target and reconcile post-snapshot writes; define RPO/RTO (proposed pilot RPO <=24h, RTO <=4h, owner approval required), audit manifest/retention/access. No DNS until pilot signoff. Old site export-only/legacy banner after cutover; not a live writable shared peer. Review auth hostname and rollback routing; code rollback doesn't undo data writes. Monitor error rates, failed saves/imports, auth failures, cost, backup freshness. Verify actual quotas and billing before paid activation.

M5: preserve scope; future PWA/display/AI/optional Homestead OS contracts, not blockers for static mirror. Avoid premature backend rewrite or provider lock-in; portable schema/exports, capability boundaries.

Cloudflare docs verified for routing/preview behavior:
- https://developers.cloudflare.com/workers/static-assets/binding/
- https://developers.cloudflare.com/workers/versions-and-deployments/version-urls/
- https://developers.cloudflare.com/workers/previews/
- https://developers.cloudflare.com/workers/ci-cd/builds/configuration/
- https://developers.cloudflare.com/workers/configuration/routing/workers-dev/

## Test gates

| Gate | Evidence required |
|---|---|
| Static build | Native Node test outputs, allowlisted inventory, route/header smoke tests, actual mobile/browser report, owner publication approval |
| Shared backend | Auth/tenant isolation negative tests across every route/host, staging isolation, D1 migration, transaction/idempotency/R2 failure tests |
| Data readiness | Canonical reconciliation, schema coverage, variant/purchasing fixtures, status migration and strict gates, no duplicate parent totals, full step mapping regression |
| Import/pilot | Two-device synthetic then authorized family exports; hash/count reconciliation; duplicate/conflict/offline/quota failure tests; visible save errors |
| Cutover | Owner signoff, restore rehearsal, rollback runbook, monitoring and explicit DNS/billing decisions |

**Do not close issues from source inspection alone.** Record actual implementation commit, test environment, results, failures and any approvals. Start #7 with build branch and #6 with canonical reconciliation/readiness in parallel; #9 depends on #6 data contract, #8 auth/storage contract. No migrations or service activation performed in this audit.
