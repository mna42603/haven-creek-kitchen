# The Farm Kitchen — Cloudflare migration roadmap

**Status:** Planned; infrastructure not provisioned.  
**Parent:** [#2](https://github.com/mna42603/haven-creek-kitchen/issues/2)  
**Plan date:** 2026-12-07  
**Application:** Existing Farm Kitchen GitHub Pages prototype.

## Objective

Retain the existing Farm Kitchen design, workflows and ongoing artwork improvements. Enable GitHub-driven development, protected previews and owner-approved deployment without requiring a desktop computer or home server to be online. Move to an authenticated, shared family application only after explicit data migration and validation. Keep the private canonical archive private.

## Target architecture

GitHub → reproducible allowlisted build → Cloudflare Workers with static assets → versioned authenticated API → D1 (structured application state) and private R2 (photos and attachments). Separate staging and production Workers, databases and buckets. Staging uses synthetic data. Browser-local offline cache and operation outbox support intermittent connectivity. Independent standard-format backup exports remain recoverable outside Cloudflare.

Initially mirror only the approved existing public static content. Do not expand publication scope without approval. Original source scans and private family review data are never static build assets. The current GitHub Pages site remains usable during migration.

## Ordered work packages

| Phase | Issue | Dependency | Exit gate |
|---|---|---|---|
| M0–M1: build and static mirror | [#7](https://github.com/mna42603/haven-creek-kitchen/issues/7) | Owner GitHub connection for deployment | Reproducible allowlisted build, protected preview, verified mirror, existing Pages unchanged |
| M2: family identity, API, storage | [#8](https://github.com/mna42603/haven-creek-kitchen/issues/8) | M1; explicit provisioning/billing approval | Authorized access only, staging isolation, versioned migrations and recovery tests |
| M3: export/import and readiness | [#9](https://github.com/mna42603/haven-creek-kitchen/issues/9) | M2; coordinate [#6](https://github.com/mna42603/haven-creek-kitchen/issues/6) | Reconciled data, no lost writes or duplicates, trustworthy shopping calculations |
| M4: pilot and cutover | [#10](https://github.com/mna42603/haven-creek-kitchen/issues/10) | M0–M3 acceptance | Two-device pilot, restore drill, owner signoff and separate DNS approval |
| M5: optional expansion | [#11](https://github.com/mna42603/haven-creek-kitchen/issues/11) | Successful pilot and separate scope approval | PWA/display/integration design and acceptance plan |

## M0–M1 — Build and deploy a parallel site

- [ ] Start implementation in a migration branch from current main; rebase/reconcile active recipe and UX work before merging.
- [ ] Pin Node and Wrangler with a lockfile. Build an explicit dist allowlist for approved HTML, CSS, browser scripts, public JSON and assets. Exclude private records, source scans, tests, tooling, repository metadata, credentials and internal planning documents.
- [ ] Run existing ingredient, recipe-step and meal-choice regression tests and applicable intake/media checks. Validate links and asset inventory.
- [ ] Owner signs in to Cloudflare and grants Workers Builds GitHub integration access **only** to this public application repository. Never authorize the private recipe archive.
- [ ] Configure separate preview and production deployments, PR status/preview URLs, protected staging and owner approval before production promotion. Do not assume branch previews isolate data bindings.
- [ ] Deploy static mirror at Cloudflare-assigned workers.dev hostname. Verify home, cookbook, recipe reader, planner, pantry, review, scanner and print routes on phone/tablet/desktop.
- [ ] Keep Pages live. No domain transfer or DNS change.

## M2 — Shared private family application

- [ ] Design stable household, member, recipe, ingredient, step and variant IDs; versioned API and schema migrations. Store household-scoped recipe revisions, review events, weekly plans, pantry, shopping state, attachment metadata and import/audit receipts.
- [ ] Keep original recipe source/provenance in the private canonical archive until a separately approved authority transition. Do not create two independent writable masters. D1 becomes authoritative for shared runtime state after accepted import.
- [ ] Use Cloudflare Access or equivalent for the family pilot. Verify signed identity, issuer/audience/expiry and household membership/role on every private API and object operation. Default deny, least privilege, CSRF/origin protection, rate limiting, redacted logs and no caching of personalized responses.
- [ ] R2 originals are private. Upload/download via authenticated API; validate file size/type and ownership. Only explicitly approved public derivatives may be published.
- [ ] Physically separate staging and production bindings; verify preview cannot read or write production records.
- [ ] Add quota/error handling and monitor usage. Start within free allowances where practical; verify current pricing and account settings before provisioning. R2 activation and any paid plan/usage require owner approval. No guaranteed zero-cost operation.

## M3 — Preserve existing data and fix data-quality gates

A new origin cannot read the existing site's browser-local storage. Add explicit, user-triggered export on the old site and authenticated import on the new site.

- [ ] Export all weeks, selected week, pantry, stock, bought items, ingredient choices and version fields from hcf-preview-v1.
- [ ] Export review events and local drafts from hcf-review-v1, per-user seen state from hcf-recipes-seen-v1, and locally stored photos from haven-creek-recipe-photos IndexedDB. Collect original scan files separately if not retained.
- [ ] Import preview with counts, schema/version validation, attachment manifest and checksum, idempotency and explicit conflict resolution. Historical self-entered actor names are unverified. Preserve old device storage.
- [ ] Reconcile the private canonical archive with approved ingredient corrections. Track unresolved measurements, alternatives and composite components; do not silently invent quantities.
- [ ] Complete #6 readiness controls before authoritative shared shopping activation. Draft capture remains possible; incomplete or structurally invalid recipes cannot be silently promoted to meal-planning-ready. Explicit manual quantity checks remain visible.
- [ ] Verify ingredient step links, one/two batch scaling, flour grain breakdown without double counting, mutually exclusive pan-size formulas and seasoning alternatives.
- [ ] Implement revision-aware offline outbox/cache, operation IDs, retries and visible pending/synced/error states. No silent last-write-wins.

## M4 — Pilot, backups and cutover

- [ ] Pilot with two family devices: scan a draft, review and approve, plan meals, shop, pantry checks, concurrent edits, offline/reconnect, image uploads and print.
- [ ] Run full regressions, cross-household and unauthenticated access tests, direct object URL and preview isolation tests.
- [ ] Reconcile record counts and attachment checksums. Test restore from standard JSON/SQL and media export to independent encrypted storage, including NAS backup if configured. D1 time travel is not the sole backup.
- [ ] Record deployment version and pre-cutover data snapshot. Code rollback is separate from database rollback; preserve and reconcile new writes.
- [ ] Obtain owner approval of pilot and recovery; choose domain/subdomain and authorize DNS separately.
- [ ] Label the old Pages site legacy/read-only mirror and export route. Do not imply its local state reflects the shared application.

## M5 — Future development, not a migration prerequisite

Installable PWA, shared wall-mounted portrait/landscape touch display with guest-safe mode and device enrollment, optional versioned Homestead OS integration with clear ownership of household inventory/calendar/tasks, AI-assisted extraction and review, optional local Ollama. Commercial identity, multi-tenant onboarding and billing require separate validation and approval. Do not add these to the initial migration critical path.

## Release gates and decisions

- **Before static mirror:** no public-content expansion; no private assets or secrets; owner grants scoped GitHub connection.
- **Before shared pilot:** privacy, access, data isolation and backup tests pass; no private data imported without permission.
- **Before cutover:** recipe readiness, device migration/reconciliation, real-device UX, restore drill and owner signoff; explicit DNS approval.
- **Before paid activation:** verify actual quotas, billing and alert controls; owner approval.
- **Rollback:** keep legacy site available; retain deployment/version history and backup exports; preserve new shared writes during recovery.

## Coordination and progress

The parent issue #2 is the migration status tracker. Update each phase issue with implementation PRs, test evidence, unresolved blockers, owner decisions and deployment status. Do not close a phase based on code alone. Existing issues #1 (artwork), #3–#5 (UX/display) and #6 (data quality) remain in scope as linked dependencies, not duplicated here. Static hosting can proceed while recipe normalization continues, but shared shopping readiness cannot bypass #6.

Next builder action: #7, create the reproducible deployment branch and verify it against latest main. Next owner action: connect the public repository in Cloudflare when the build is ready.

## References

- https://developers.cloudflare.com/workers/static-assets/migration-guides/github-pages-to-workers/
- https://developers.cloudflare.com/workers/ci-cd/builds/
- https://developers.cloudflare.com/workers/configuration/cloudflare-access/
- https://developers.cloudflare.com/d1/reference/time-travel/

These are planning references; confirm current service limits, pricing and configuration requirements during implementation.

## Independent audit amendments — 2026-12-07

Read [code and migration readiness audit](cloudflare-readiness-audit.md) before implementation. Static mirror is a conditional GO; shared-data activation and cutover are NO GO until P0 findings are resolved. Add publication-field allowlist and anonymous direct-route checks; distinguish isolated previews from version URLs; protect static routes where necessary; make CI/browser testing and durable save failure handling mandatory. Reconcile canonical archive and strict status/variant semantics before shared shopping. Add storage adapter and tested atomic import, transaction/idempotency, R2 staged attachment recovery, restore targets and monitoring. Track findings against #6–#10; no new public/private data disclosure or production activation is authorized.

## Family contributor and guided capture amendment

[Family capture implementation specification](family-capture-design.md) is a mandatory M2–M4 dependency, not M5 scope. M1 may stage a synthetic UI prototype. M2 includes invite-only email PIN identity, independent family membership and contributor ownership, private multi-page originals and resumable capture. M3 assigns the 123 baseline recipes to Amanda while preserving attribution, reconciles source scans, and validates independent artwork/cooking readiness. M4 requires older-adult unassisted capture, real-device accessibility, authorization and recovery tests. Existing provisioning, publication and cutover approval gates remain unchanged.
