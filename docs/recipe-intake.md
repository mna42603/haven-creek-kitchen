# Family recipe capture and review

[Coordination tracker](https://github.com/mna42603/haven-creek-kitchen/issues/19) · [Contributor instructions](../AGENTS.md) · [Existing private service](../family/README.md)

## Desktop-only decision

**Owner decision • Windows desktop only.** Run the application, SQLite, private originals, recognition worker and Ollama on the same PC. Use IPv4 loopback only. The pilot address is `http://127.0.0.1:43810`. For this pilot, leave `KITCHEN_BIND` unset so the family service stays on its default `127.0.0.1`, and never set it to `0.0.0.0`, `::`, or a LAN address. The #38 launcher listens only at that same address. Keep the worker endpoint configurable and retain dedicated token authentication, host and port checks, network restrictions and lease validation. Synthetic test accounts and console PINs stay the public default. An optional private `DesktopPilot-v3/local-auth.json` on this PC, kept outside git and ignored in review builds, may send that desktop's email PINs.

**No NAS changes until separately authorized, including after December 18.** Defer Tailscale, LAN or public listeners, NAS and shared-service mail, family invitations, phone networking and deployment to shared services. Leave wedding services and public GitHub Pages behavior untouched. Use synthetic data until the Windows junction fix in #62 is independently verified and private testing is cleared. Gates before any NAS use: #46 item 2, plus #62's must-fix item before real family photos.

Any access from off the desktop is decided by the owner and the team lead. It goes tailnet first, then a LAN-only port with a token plus an IP allowlist, and never the public reverse proxy. The HTTPS reverse-proxy text in the deferred runbooks (`family/README.md` and `docs/synology-family-service.md`) does not apply until that decision.

| Priority | Lead | Deliverable |
|---|---|---|
| P0 | Casey | Review #64 for #54, verify the required gate, then rerun the merged worker on Windows. |
| P0 | Wes | Fix #62 Windows junction handling and prove cleanup stays inside the temporary directory with synthetic Windows fixtures. |
| P0 | Codex | Own the next desktop candidate under #38. Reconcile #31, #34, #35 and #37 with current main and the #23 worker. Keep manual capture working with recognition disabled. |
| P0 | Arthur / ChatGPT | Verify #24, #29 and the #38 consistency fix against #25 and #26. Reject half a cup becoming 112 cups and tsp becoming tbsp. Check that corrections require fresh review. |
| P1 | Grok team | Verify offline inference, network isolation, desktop restart, interrupted leases, cleanup and recovery. |
| P1 | Arthur / ChatGPT | Run the #27 benchmark per #30. Separate synthetic results from the 30 private examples and report missed quantities. |
| P2 | Grok team | Continue #46, #49, remaining #58 and #63 without delaying desktop integration. Keep #20 on hold. Private-staging exit criteria: #20 stays open until real SMTP, real-device sign-in, and Container Manager checks pass. |

## Acceptance demo

Use a synthetic two-sided card or multi-page upload. Save and reopen the originals, run recognition against the actual local service, correct an uncertain fraction as a second reviewer, approve the new revision, publish deliberately to the test cookbook, then plan different batches in two households. Verify their shopping totals, original checksums, page order and privacy. Repeat with the worker stopped, restart it and confirm a late result cannot replace manual corrections.

Report the exact app and worker commits, Windows version, test counts, skipped checks, blockers and rollback in #38. Keep secrets, private paths, photos, raw recognition output and family information out of GitHub. A mock benchmark or a passing CI run alone does not establish end-to-end acceptance.

## Where we start

- GitHub Pages serves the public cookbook. Static scanning uses browser storage, file import and a rule-based print reader that can reject noisy results. Preserve that fallback. Browser data can disappear. No new private material belongs in Pages.
- The family Node/SQLite service includes email PINs, household ownership, shared plans, contributor credit and shared draft text. Original files and later review edits currently remain browser-local. Test console PINs, desktop storage and recovery through #38. Do not represent the current shared text endpoint as private capture storage.
- Use one Windows PC. A stopped PC cannot accept uploads. A stopped worker must never prevent a manual save. Use the prior [Cloudflare design](day-one-scanning-architecture.md) for migration context. Issues #2 and #7–#12 do not gate this pilot. Preserve the work on #6 and the artwork conventions in #1. No automatic cloud failover, paid recognition, public export or historical migration.

## Delivery sequence

| Milestone | Lead and issue | Evidence to proceed |
|---|---|---|
| Desktop integration | Codex #38 with Grok #23 | Real local service and worker, synthetic inputs, no external dependencies during processing |
| Durable capture | Codex #21 and #22 | First demo through manual review handoff, including retry after desktop shutdown |
| Local recognition | Grok #23 | Traceable suggestions against frozen examples, offline fallback and failure recovery |
| Quantity and recipe rules | ChatGPT #24 | Reviewed fixtures for ambiguous quantities and components, reconciled with #6 |
| Family review | Codex #25 | Private assignment, conflicts, preserved history and revision-specific decisions |
| Cookbook and planning | Codex #26 | Family publication, optional artwork and independent household totals |
| Acceptance | ChatGPT #27 and project owner | Benchmark, physical device checks, remaining risks and explicit rollout decision |

Work in parallel on desktop integration, synthetic worker checks and review fixtures. Freeze benchmark references before tuning. Keep the #38 baseline separate from main. The next candidate needs a deliberate local worker connection. Never make recognition a prerequisite for saving or manually transcribing a recipe.

## Capture experience

1. Offer **Take a picture**, **Choose pictures**, **Upload documents** or **Type a recipe**. Reuse the Farm Kitchen masthead, typography, colors and touch controls. Keep one prominent next action, a visible back action and readable status messages. Preserve the existing full-screen home layout.
2. Support a full sheet, small card or book. Prompt for glare, blur, cut edges, shadows and skew when detectable. Show the detected crop and let the user adjust it or keep the whole page. Keep color originals with marginal notes. Never overwrite them with enhanced images.
3. Ask **Is there more to this recipe?** Offer **Back of card**, **Another page**, **Choose files** and **Done**. Show ordered thumbnails, side labels and page count. Allow rotate, retake, reorder, remove, undo and resume. A retake supersedes the earlier version. Do not discard a source silently.
4. Preserve order for JPEG, PNG, WebP, PDF, DOCX and TXT. Expand PDFs into ordered page references. Try embedded text before OCR, including scanned or mixed PDFs. Preserve DOCX paragraph and table order where available, flag unsupported elements. Report unsupported formats and limits before losing work. Keep the existing eight-file, 12 MB per file and 2 MB text limits until tested changes are approved. Bound decoded pixels, expanded document sizes and processing time separately.
5. Distinguish **On this device**, **Uploading**, **Saved on server**, **Waiting for reader**, **Needs review** and **Retry**. Only show server confirmation after stored bytes and their manifest are verified. If the local service is offline keep a resumable local draft when storage permits. On quota failure offer a download and avoid a false success message.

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
- The desktop worker pulls from **POST /internal/jobs/lease** over an authenticated private connection. Give the worker time-limited access only to leased inputs. **POST /internal/jobs/{id}/result** requires the lease, input hashes and capture version. Accept one result, reject stale writes, retain manual edits and make duplicate delivery harmless. Expired leases retry with bounded backoff. After repeated failures offer retry or manual entry. Clear temporary desktop files after each attempt.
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

Use a private local Windows data folder outside the checkout and synchronized drives. Store originals separately and keep SQLite, originals, manifests and configuration in a recoverable backup set. Keep credentials and logs private. Confirm available capacity, retention and deletion policy before using real examples. Restore to isolation and verify every checksum before migration. Use feature switches for local capture and recognition. On rollback stop leasing, preserve pending work, revert the application and restore compatible data if necessary. Keep the public site and unrelated NAS services untouched.

## Acceptance protocol for #27

Use six distinct groups of five recipes each — clean print, photographed book pages, handwritten block letters, cursive, two-sided cards and multi-page recipes. Count each recipe once and tag overlaps. Include glare, shadows, countertop noise, faint pencil, crossed-out quantities, fractions and missing pages. Keep the real collection private with permission. Start with the previously failed photographed page and a synthetic equivalent. Verify eight ingredients, five steps, yield, notes, unaltered fractions and an unresolved missing component page. A rejected read is safer than a false success and still counts as a miss.

Freeze reference transcriptions independently of the system. Separate tuning examples from acceptance examples and mark known regressions. Score before human corrections. Report correct exact quantity-and-unit pairs divided by all expected pairs for printed and handwritten regions separately. Include missing and abstained pairs in the denominator. Break out cursive, page grouping, invented quantities, review burden, latency and device failures. Never round a failing score up.

Proposed pilot targets are at least 99% printed and 95% handwritten measurement accuracy, 100% original recovery by checksum after restore and zero silently invented measurements. These are targets, not results. Require zero unauthorized cross-household reads and writes. Report counts alongside percentages. Any privacy leak, lost original or silently invented measurement blocks release. If recognition misses its targets, keep it disabled for the affected cases and evaluate manual capture separately.

Record native Windows and browser results, desktop service and worker restarts, duplicate retries, concurrent reviewers, account removal and offline checks. Use emulation for phone and touch layouts. Defer physical networked devices and NAS recovery until separately authorized. Report versions and unresolved risks to #19. A project-owner decision is required before live rollout.
