# Day 1 Cloudflare family scanning — architecture and data contract
Date: 2026-12-08. Proposed implementation contract, not provisioned or deployed. Parent #2; dependencies #6, #7, #8, #9. Source baseline 7bf693ce0e8d0639794d4634e1cd9e8d874d9620. Characterization and purchasing spike committed in 0b72506bb08d4de15e5d44ca788946b29df37689.

## Release decision
M1 static mirror is hosting validation, not shared scanning. First useful vertical slice after M1: authenticated family captures printed recipe, saves original images privately, saves recoverable draft, another authorized family member opens it, reviews and approves a structured revision. No paid AI or desktop dependency; manual transcription fallback, handwriting source capture now/recognition later. No automatic publication or shopping readiness. Full historical migration, wall display and AI not prerequisites for synthetic/new-recipe pilot. #6 canonical schema/readiness gate still applies to every promoted recipe. Do not claim imported cookbook shopping-ready until reconciliation. Owner separately approves Cloudflare connection, billing, private-data pilot, and domain cutover.

## Architecture and authorities
- Existing mobile UI and static public catalog stay intact during transition. Create authenticated staging Worker + D1 + private R2 separate from production. Use same-origin API and private asset authorization; no raw private recipe JSON in static assets, verify alternate hostnames and preview routes. Build/public catalog is derived read-only publication, not a writable master.
- D1 stores household-scoped capture/review/recipe records and immutable revisions, with normalized ID-indexed operational projections. R2 contains original pages and derived media; store bytes outside D1. For the pilot, D1 is authoritative for newly captured private drafts and revisions only, with portable export to private archive; existing canonical archive remains authoritative for legacy originals until explicit reconciliation. No dual independent editing. Publish from one approved revision with audit receipt. Maintain stable legacy ID map, never title slug as identity.
- Shared domain module independent of Workers, UI, OCR and future AI. Extraction proposes; validator checks; approval is explicit; purchasing projection consumes approved revision + chosen variant + batch quantity. UI, API, import, export, planner and pantry use same validation/projection. Do not require an LLM to run tests or save a draft.
- Day 1 use pinned/self-hosted vetted OCR runtime/model, browser OCR and manual entry. Original photos durable independent of OCR success; preserve raw page transcription with engine/version, page reference, uncertainty and edits. Do not infer unknown quantities. Future provider-neutral extraction can use structured outputs, never directly publish. Avoid long-running OCR in Worker; if server jobs introduced, persist job IDs and use idempotent bounded retries.

## Proposed logical model (implement and validate SQL in next PR)
Use stable UUID/ULID IDs, household scope on all private rows, foreign/composite keys, timestamps, unique constraints, revision checks and migration version. Store draft/revision document as one canonical validated JSON payload; normalize indexed shopping/search projections deterministically from it, not independent editable copies. Choose exact rational/decimal representation for amounts and compatible units; avoid floating-point accumulation in authoritative data. Initial spike uses numbers only for limited fixtures, not production precision.

| Entity | Required fields / relationships |
|---|---|
| household, member | household_id, member_id, verified identity subject, role, active status; membership unique per household/subject |
| recipe | household_id, recipe_id, legacy_id optional, current_revision_id, archived_at; stable identity |
| capture | capture_id, household_id, recipe_id or pending recipe link, actor, state, client operation ID, expected page count, timestamps |
| source_page | page_id, capture_id, page ordinal, immutable original attachment_id, original mime/size/hash, raw transcription, extraction engine/version; unique ordinal per capture |
| attachment | attachment_id, household_id, capture_id, object key server-generated, expected/actual bytes/hash, mime, state pending/verified/failed, derivative_of nullable |
| recipe_revision | revision_id, recipe_id, parent_revision_id, schema_version, title/yield, source refs, component/ingredient/step/choice document, review state, revision hash, author/time; immutable once saved |
| review_issue / event | revision_id, stable issue ID, source anchor, reason, proposed value, answer/correction, actor, timestamp; stale approval invalidated when relevant content changes |
| ingredient catalog | stable ingredient ID, display name, aliases, compatible unit dimensions, household/global scope; do not merge preparation into identity |
| meal plan item | household_id, item_id, date/meal, approved recipe_revision_id, batches, selected choice IDs, optional choices; freeze revision or explicitly upgrade |
| operation receipt / publication | household_id, actor, client operation ID, payload hash, resulting revision/status; idempotent replay, same key/different body conflict; approved public field projection only |

### Revision document contract
- components are named groups with stable IDs (dough, filling, mash, topping); not shopping items.
- ingredient rows: stable ingredient_row_id, component_id, original_text, source anchor, ingredient_id, quantity (exact amount/range/manual unknown), unit, preparation, optional flag, choice membership, kind purchase/composite/prepared_reference. Parent composite includes ordered purchasing children or a versioned subrecipe reference, never both counted; reject cycles, invalid references, unresolved choices and duplicate child IDs. Units explicit and dimensionally compatible; do not guess weight/volume conversion. Preserve alternate printed measure without purchasing twice.
- choices: stable set/option IDs, exactly-one or optional selection policy. Examples pan size, Pop-Tart flavor, prepared vs homemade Cajun. Selection belongs to meal plan item; different items can use different options.
- steps: stable step_id, ordered source text and approved instruction, ingredient row references, repeated uses permitted, step-specific amount only if source supports it. Unknown links remain flagged; component assembly references are not purchases.
- provenance: source page/line or typed text, attribution/family story, captured and corrected versions, actor/time; permission flags separate from review.
- lifecycle is explicit: capture pending/uploading/source_verified/extraction_failed/extracted; recipe draft/review_pending/family_reviewed/cooking_ready/shopping_ready; visibility private/public_approved independent. Unknown state fails closed. Distinguish unresolved quantity from approved manual check. Invalid compounds or unresolved variant definitions block shopping readiness; variant selection required per planned item before list generation. Draft always saveable, even if no title or directions yet (temporary label). Revision approval does not imply tested in kitchen.
- Derived shopping projection expands only purchased leaves, skips prepared references, applies one variant and optional choices, then multiplies batches and aggregates compatible canonical ingredient/unit dimensions. Reuse for pantry matching. No partial authoritative totals when a blocking selection is missing; display a precise action to resolve.

## Day 1 transaction and API design
Proposed endpoints (versioned, authenticated, household-scoped; actual route names flexible):
1. POST /api/v1/captures creates draft capture with client UUID/idempotency receipt and expected page manifest. Save capture even before OCR. Use device IndexedDB outbox for durable pending pages where supported; show failure if storage full; do not promise offline persistence when browser denies it.
2. PUT /api/v1/captures/:id/pages/:pageId uploads one bounded page at a time through authorized Worker streaming to R2 binding, with server-owned object keys, verified identity and membership, declared and actual type/size, checksum verification and safe decoding/preview. Limit existing UI eight pages/12 MiB each; avoid buffering multi-page request. Stream with bounded byte checks; actual bytes/metadata verify before finalize. If using presigned URLs later, narrow scope/expiry, CORS, validate uploaded object before finalize, no public buckets. Original immutable; derivative separately stored. Never accept path/household from untrusted client.
3. POST /api/v1/captures/:id/finalize verifies complete expected manifest and writes confirmed attachment/page metadata + capture state in D1. R2 and D1 not one transaction: pending/staged state, idempotent finalize, reconcile abandoned objects, retry missing uploads; never display 'originals saved' before receipt. Avoid duplicate by stable operation/page IDs; identical retries safe; different bytes same ID conflict. No deleting verified originals during retries.
4. POST /api/v1/recipes/:id/revisions with base revision and operation ID saves raw text, extraction candidate/edited structured payload and validation issues. A D1 atomic batch or conditional mutation plus receipt must be tested; stale base => 409 conflict, not overwrite. Limit request size; server validates every payload. Extraction failure leaves source intact.
5. GET /api/v1/review lists authorized pending revisions; GET revision/source pages checks role; review corrections and approval endpoints create new revision/events and recompute readiness. Another authorized device sees saved draft. Never trust self-entered actor.
6. POST /api/v1/meal-plan/items accepts only approved shopping-ready revision with valid choices/quantity or explicitly blocked item; server computes projection, not client totals. Keep this gate even if day-one pilot does not expose full planner. Private responses no-store; CSRF/origin controls; rate limits, safe logs; no raw images/text in logs.

## UX acceptance
1 camera action, add/reorder pages, then Save & Read; persist immediately. Show distinct statuses: saved on this device, uploading, originals saved, reading, needs review, family saved, shopping ready. If interrupted, resume from same capture, not new duplicate. On printed OCR failure, show text entry/edit, never lose source. For handwritten source: archive now, manually transcribe, don't claim handwriting recognition. Signed-in identity replaces mandatory self-entered contributor; optional attribution/story. Review source side-by-side or toggle on mobile; ask only actionable Yes/No/correction questions. Family reviewed is not automatically shopping ready. No upload without authorized pilot and clear indication.

## Tests performed now
Baseline script tools/scan-baseline.test.cjs uses actual scanner.js with mock DOM/localStorage and synthetic transcriptions (not OCR images).
| Fixture | Actual observed behavior | Required behavior |
|---|---|---|
| Plain printed pancakes | correct section split, raw-only ingredient rows | structured quantities and names |
| Pie with filling line | compound row + Crust heading stored as ingredients | individual component rows |
| English Muffins | unsplit 500 g flour blend | 250 g each grain; no parent purchase |
| Pop-Tarts | headings treated as ingredients | exclusive flavor choices |
| Inline Ingredients:/Directions: | both sections empty | recognize or prompt |
| No headings | both sections empty | manual fallback with no data loss |
| Multi-page continued cake | repeated title becomes step | page provenance and continuation detection |
| Partial draft with two source pages | pending review saved but originals not archived | durable page receipts or explicit local pending state |
34 characterization assertions passed in JS harness. Passing means gaps reproduced, not that requirements pass.
Test-only tools/purchasing-contract.spike.test.cjs: 16 assertions passed in JS harness for blend mass and two-batch math, prepared reference, exclusive variant, draft/unknown rejection, manual quantities, duplicate row ID, missing ref, unresolved component, optional flag and invalid batches. This spike is NOT production validation, parser or D1 implementation. It intentionally lacks full exact arithmetic, nested graph/cycle checks, schema validation, unit conversion, provenance, auth, and transaction handling. Native Node/CI, actual OCR, mobile camera, SQLite/D1 migration and R2 upload testing remain outstanding.

## Next tests before cloud (no account needed)
- Synthetic source images from printed fixtures (actual camera/lighting and OCR, separate from text extraction); multi-page, rotated, cropped, fractions, low contrast, OCR confusion, omitted unit, handwritten manual path, duplicate title; compare against ground truth. No private data in fixtures.
- Build shared pure parser/validator/projection, exact units + graph/variant validation; run native node tests and schema validation on all 123 records; legacy status migration and curated step map regeneration. Golden shopping outputs including sandwich bread each size, Pop-Tarts each flavor, apple pie, English Muffins 1x/2x; unknowns blocked/manual as approved.
- Implement D1 SQL migration draft and exercise in local SQLite/Wrangler with foreign keys enabled, tenancy and uniqueness constraints, idempotency and stale revisions, atomic rollback. Mock/integration R2: retry after network interruption, wrong hash/type/size, missing page, duplicate bytes/operation, crash between object write and metadata finalize, pending cleanup, storage quota.
- Browser Playwright smoke: 320px portrait and landscape, camera file picker simulation, close/reopen, offline/online, storage failure, two sessions, no private data leaked by static assets. Native real-device camera test required separately.
- Cloud staging: real D1/R2, Access identity across hostnames, direct API/object negative tests, two authenticated devices, backup/export/restore. No production domain/DNS yet. Proposed quality gate: 100% source files accounted for; no silently incorrect quantities, no double count, no hidden save failure, no unauthorized reads/writes; report extraction accuracy separately, do not hide OCR errors behind auto-approval.

## References
- https://developers.cloudflare.com/r2/get-started/workers-api/
- https://developers.cloudflare.com/r2/api/s3/presigned-urls/
- https://developers.cloudflare.com/r2/buckets/cors/
- https://developers.cloudflare.com/workers/platform/limits/
- https://developers.cloudflare.com/d1/platform/limits/
- https://developers.cloudflare.com/changelog/post/2026-09-01-d1-free-tier-limit-enforcement/

Workers request body limits depend on zone plan; one-page streaming is preferred over near-limit aggregate bodies. D1 free daily limits now fail requests when exceeded; surface failures and preserve pending captures. Confirm actual account quotas before activation.

## Implementation order
A. #7 static mirror/build pipeline + #6 portable contract and canonical reconciliation in parallel.
B. #8 authenticated capture vertical slice with local D1/R2 tests, then isolated staging; implement minimal new-draft capture/review before full shared planner.
C. #6 readiness validator + #9 portable import/export and per-item selections; pilot synthetic first, then owner-approved new family scans. Historical migration separate.
D. #10 owner-approved pilot, restore, cutover. Do not close scan slice until actual two-device photo and review receipts pass.
