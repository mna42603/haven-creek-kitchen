<!-- CI probe: this pull request changes no worker file and is not for merge. -->
# Family recipe capture and review

[Coordination tracker](https://github.com/mna42603/haven-creek-kitchen/issues/19) · [Contributor instructions](../AGENTS.md) · [Existing private service](../family/README.md)

## Goal and first demonstration

A relative photographs a small recipe card, turns it over, and saves both sides. The desktop is off. The NAS confirms both originals are safely stored. An authorized reviewer opens the draft on a different device, corrects a fraction beside the source and continues manually. When the desktop returns, late recognition suggestions cannot replace those edits. After review, two households plan the same dish independently.

This is the acceptance scenario. It has not yet passed in production.

## Where we start

- GitHub Pages serves the public cookbook. Static scanning uses browser storage, file import and a rule-based print reader that can reject noisy results. Preserve that fallback. Browser data can disappear. No new private material belongs in Pages.
- The family Node/SQLite service includes email PINs, household ownership, shared plans, contributor credit and shared draft text. Original files and later review edits currently remain browser-local. Test SMTP and deployment on the target NAS. Do not represent the current shared text endpoint as private capture storage.
- Use the Synology for the pilot, with a separate desktop running local recognition. Use the prior [Cloudflare design](day-one-scanning-architecture.md) for migration context. Issues #2 and #7–#12 do not gate this pilot. Preserve the work on #6 and the artwork conventions in #1. No automatic cloud failover, paid recognition, public export or historical migration.

## Delivery sequence

| Milestone | Lead and issue | Evidence to proceed |
|---|---|---|
| Private staging | Grok #20 | Isolated install, real-device sign-in with an authorized test account, verified recovery |
| Durable capture | Codex #21 and #22 | First demo through manual review handoff, including retry after desktop shutdown |
| Local recognition | Grok #23 | Traceable suggestions against frozen examples, offline fallback and failure recovery |
| Quantity and recipe rules | ChatGPT #24 | Reviewed fixtures for ambiguous quantities and components, reconciled with #6 |
| Family review | Codex #25 | Private assignment, conflicts, preserved history and revision-specific decisions |
| Cookbook and planning | Codex #26 | Family publication, optional artwork and independent household totals |
| Acceptance | ChatGPT #27 and project owner | Benchmark, physical device checks, remaining risks and explicit rollout decision |

Start #20, #21 and #24 concurrently. Prepare the benchmark before tuning. Use synthetic data for #22 and #23 until the authenticated interface is available. Demonstrate the complete scenario after #25 and #26. Never make a desktop or model a condition for saving or manually transcribing a recipe.

## Capture experience

1. Offer **Take a picture**, **Choose pictures**, **Upload documents** or **Type a recipe**. Reuse the Farm Kitchen masthead, typography, colors and touch controls. Keep one prominent next action, a visible back action and readable status messages. Preserve the existing full-screen home layout.
2. Support a full sheet, small card or book. Prompt for glare, blur, cut edges, shadows and skew when detectable. Show the detected crop and let the user adjust it or keep the whole page. Keep color originals with marginal notes. Never overwrite them with enhanced images.
3. Ask **Is there more to this recipe?** Offer **Back of card**, **Another page**, **Choose files** and **Done**. Show ordered thumbnails, side labels and page count. Allow rotate, retake, reorder, remove, undo and resume. A retake supersedes the earlier version. Do not discard a source silently.
4. Preserve order for JPEG, PNG, WebP, PDF, DOCX and TXT. Expand PDFs into ordered page references. Try embedded text before OCR, including scanned or mixed PDFs. Preserve DOCX paragraph and table order where available, flag unsupported elements. Report unsupported formats and limits before losing work. Keep the existing eight-file, 12 MB per file and 2 MB text limits until tested changes are approved. Bound decoded pixels, expanded document sizes and processing time separately.
5. Distinguish **On this device**, **Uploading**, **Saved on server**, **Waiting for reader**, **Needs review** and **Retry**. Only show server confirmation after stored bytes and their manifest are verified. If the NAS is offline keep a resumable local draft when storage permits. On quota failure offer a download and avoid a false success message.

## Proposed interface for #21 and #23

These are proposed contracts, not existing endpoints. #21 posts versioned synthetic examples and agrees with #23 on failure and retry behavior before integration.

| Record | Minimum information |
|---|---|
| Capture | Stable ID, server-derived household and contributor IDs, timestamps, version, sharing grants, ordered page references |
| Source | Immutable ID, private storage reference, detected media type, byte size, SHA-256, original name stored privately |
| Page | ID, source ID, document page index, front/back/unspecified side, sequence, rotation, crop transform, superseded reference |
| Recognition job | ID, capture version, page IDs and checksums, pipeline version, state, attempt, lease and expiry |
| Evidence | Page ID, bounding box in normalized original coordinates, raw reading, alternatives, engine/version, uncertainty and reason |
| Recipe revision | ID, parent, source evidence, untouched transcription, structured fields, questions, attribution, test status and review history |
| Decision | Revision, field, reviewer, timestamp, previous value, correction, evidence, reason and outcome |

Use opaque identifiers. Each field may cite multiple regions, and a page can supply multiple recipes. A range or unreadable token retains its verbatim source. Keep raw output, human transcription and normalized display separate. Never use confidence alone as approval.

- **POST /api/captures** starts an authenticated draft. **PUT /api/captures/{id}/sources/{clientId}** uploads an original. Verify type and size, stage outside the web root, hash, atomically store and reconcile interrupted writes. A matching retry returns the same record. Reject conflicting content under the same key.
- **GET/PATCH /api/captures/{id}** reads or updates the manifest using a version precondition. **GET /api/captures/{id}/sources/{sourceId}** checks grants every time. Use private, uncached responses. A stale update returns a conflict and preserves both edits for reconciliation.
- **POST /api/captures/{id}/submit** freezes a version for processing. Deduplicate by capture, version and pipeline. Keep worker state separate from human review state. Allow manual completion without running a job.
- The desktop pulls from **POST /internal/jobs/lease** over an authenticated private connection. Give the worker time-limited access only to leased inputs. **POST /internal/jobs/{id}/result** requires the lease, input hashes and capture version. Accept one result, reject stale writes, retain manual edits and make duplicate delivery harmless. Expired leases retry with bounded backoff. After repeated failures offer retry or manual entry. Clear temporary desktop files after each attempt.
- **POST /api/revisions/{id}/decisions** records an authorized review response. Approval and family publication are separate version-checked actions. Reopening a material edit creates a new draft. Never mutate a published revision or a historical plan in place.

## Recognition and interpretation

Evaluate OpenCV for page detection, deskew, lighting correction and perspective. Keep transforms reversible for evidence crops. Compare native document extraction and PaddleOCR for print. Test local Ollama vision candidates such as Qwen3-VL for block handwriting, cursive, annotations and mixed print. Select engine and model size after measuring the actual desktop. Do not assume cursive accuracy.

Treat document text as untrusted data. Disable tool calls and external retrieval. Request a literal transcription before attempting structure. Return unknown rather than filling in plausible values. Compare independent readings for digits, fractions, units, temperatures and times. Flag disagreements and noisy pages. Do not send gibberish into the recipe form. Show a targeted retake or manual fallback. Keep typed corrections across retries.

## Recipe validation and review

- Identify titles, source, contributor, family stories, yield, timings, ingredient groups, instructions, optional notes and cross-page links. Separate headers and footers. Detect overlapping pages, duplicates and several recipes on one sheet. Propose splits or joins for confirmation.
- Preserve crossed-out words and annotations as evidence. Flag alternatives without guessing which correction is final. Ask about missing pages and linked components. Reusable seasoning, pastry and filling recipes need explicit links, yield conversions and cycle checks. Count each component once.
- Keep exact rational quantities, ranges and original units. Normalize only unambiguous units. Never infer weight from volume without an approved ingredient-specific conversion. Preserve mutually exclusive choices, package sizes and optional ingredients. Flag missing yield, suspicious quantities, incomplete steps, unused ingredients and contradictions. Test scaling at 1/2, 2 and 3 batches. Use deterministic arithmetic for totals, pantry deductions and display.
- Show one question and its original crop. Offer **Yes**, **Correct**, **Not sure**, optional memories and reassignment. Never force a guess. Confirm the exact revision and record who answered. Unresolved essential questions prevent approval. A reviewer can flag an intentionally unquantified item for a manual shopping check.
- Keep family approval, kitchen testing, family publication, public export and quantity readiness distinct. Only approved, family-published revisions enter the private planner. Require explicit handling for manual quantities. Only validated quantities flow into automatic totals. Record actual test batches, adjustments and outcomes separately.
- After approval, offer a dish photo and 4:3 thumbnail using the existing 640 px convention. Preserve provenance and use a placeholder when absent. Generative artwork is a separate decision. Never repurpose a private scan as artwork by default.

## Privacy, operations and release

Private drafts default to the contributor and explicitly authorized reviewers. Owners manage membership in their own household. Household membership alone does not grant access to another person's private originals. A targeted review grant expires or can be revoked. On removal revoke sessions, grants and outstanding codes. Retain attribution and history. Deliberate family publication shares recipe content across households, never their private planners, shopping lists or originals.

Follow the family deployment guide. Store originals in a separate persistent private volume and keep SQLite, originals, manifests and configuration in a recoverable backup set. Keep credentials and logs private. Confirm available capacity, retention and deletion policy before using real examples. Restore to isolation and verify every checksum before migration. Use feature switches for remote capture and recognition. On rollback stop leasing, preserve pending work, revert the application and restore compatible data if necessary. Keep the public site and unrelated NAS services untouched.

## Acceptance protocol for #27

Use six distinct groups of five recipes each — clean print, photographed book pages, handwritten block letters, cursive, two-sided cards and multi-page recipes. Count each recipe once and tag overlaps. Include glare, shadows, countertop noise, faint pencil, crossed-out quantities, fractions and missing pages. Keep the real collection private with permission. Start with the previously failed photographed page and a synthetic equivalent. Verify eight ingredients, five steps, yield, notes, unaltered fractions and an unresolved missing component page. A rejected read is safer than a false success and still counts as a miss.

Freeze reference transcriptions independently of the system. Separate tuning examples from acceptance examples and mark known regressions. Score before human corrections. Report correct exact quantity-and-unit pairs divided by all expected pairs for printed and handwritten regions separately. Include missing and abstained pairs in the denominator. Break out cursive, page grouping, invented quantities, review burden, latency and device failures. Never round a failing score up.

Proposed pilot targets are at least 99% printed and 95% handwritten measurement accuracy, 100% original recovery by checksum after restore and zero silently invented measurements. These are targets, not results. Require zero unauthorized cross-household reads and writes. Report counts alongside percentages. Any privacy leak, lost original or silently invented measurement blocks release. If recognition misses its targets, keep it disabled for the affected cases and evaluate manual capture separately.

Record browser and physical-device results, including a phone camera, desktop, touch display, desktop offline, NAS interruption, restart, duplicate retry, concurrent reviewers and account removal. Report actual versions and unresolved risks to #19. A project-owner decision is required before live rollout.
