# Private capture v1

Run one Node 24 process. Both switches default off. To enable storage, mount a dedicated persistent volume writable by the service account outside the site and set the absolute **captureDirectory** in the private kitchen config. Keep SQLite on its own persistent volume. The staging Compose file mounts /captures for captureDirectory. Follow the Synology runbook and leave both settings absent until the isolated service has passed recovery checks. To enable the worker endpoints add a **workerToken** generated from at least 32 random bytes and provision it separately on the worker. Remove or rotate it and restart to revoke access. Restrict /internal/jobs/ to the private network over HTTPS. Do not log request bodies, credentials, file names or lease headers. Limit concurrency and rate at the proxy. Uploads are buffered up to 12 MiB each and signature checked, not decoded or scanned for malware. Use synthetic data until capacity, retention and restore have been tested.

## Capture

Same-origin family session required. Send Origin and X-Kitchen-Guard (from the signed-in page) on every write. Use application/json (3 MiB limit) except on PUT. All routes are private and no-store. No capture writes to the legacy /draft endpoint.

- POST /api/captures with {"clientId":"demo-1"} returns the same draft on retry for this account and household. An empty object always starts a new one. GET the collection to list your drafts.
- PUT /api/captures/{id}/sources/{key} with original bytes, detected MIME type and optional percent-encoded X-Source-Name. Retry with the same key and bytes. A different body returns 409. Uploads attach immutable files independently of the ordered manifest. Maximum eight originals, 12 MiB each, 2 MiB for UTF-8 text. GET with the returned source ID to download. Verify size and SHA-256.
- GET /api/captures/{id} for the manifest. PATCH with {"version":1,"text":"1/2 cup oats","fields":{"title":"Oats"},"pages":[{"id":"front","sourceId":"s1","index":0,"side":"front","rotation":0,"crop":[0,0,1,1]}]}. Array order, zero-based document indices, optional supersedes page ID. Supported string fields are title, yield, ingredients, instructions, source, family, story, notes and type. 409 means read again and preserve local edits. Inspect the returned manifest before reporting a save.
- POST /api/captures/{id}/grants with {"reviewer":"demo","expires":1800000000000} grants read-only access to this capture and **all** its originals. Use epoch milliseconds or zero to revoke. Removal revokes access. Approval and publication are separate future actions.
- Optional POST /api/captures/{id}/submit with {"version":2} deduplicates per version and pipeline. Include "retry":true to restart a manual-state job. Manual transcription is always available. GET the manifest for the current job and suggestions. Editing invalidates the previous version for worker access.

## Worker

Send Authorization with a dedicated Bearer token on every request and application/json for POST. Never send a family cookie. All examples are synthetic.

1. POST /internal/jobs/lease with {} or {"worker":"demo","pipelines":["v1"],"maxBytes":12582912}. The size hint is advisory. 204 means idle. A 200 returns id, version, pipeline, attempt, lease, expires (epoch ms), ttlMs and ordered pages including sourceId, sha256, size and type. No names or human text. Poll with jitter, stop on 401/403.
2. GET /internal/jobs/{id}/sources/{sourceId} with X-Lease. Check size and digest before decoding. Use POST /internal/jobs/{id}/heartbeat with {"lease":"opaque"} to renew the five-minute lease. Response includes expires and ttlMs. Stop on 409 and discard temporary files.
3. POST /internal/jobs/{id}/result using the lease and ordered hashes, including repeats for shared inputs. Example below uses a placeholder digest. Send identical JSON on retry, including key order. The same successful result returns 200, a conflict or stale lease returns 409. Optional metadata includes pipeline, resultId, engines, pages and timingMs. Use raw null with abstain and uncertain true when unreadable. Both box and crop are normalized original [x,y,width,height] before rotation.

```json
{"lease":"opaque","version":2,"hashes":["sha256-placeholder"],"pipeline":"v1","resultId":"00000000-0000-4000-8000-000000000001","evidence":[{"pageId":"front","box":[0,0,1,1],"raw":"1/2","alternatives":[],"engine":"mock/1","uncertain":true,"reason":"blur"}]}
```

For errors replace evidence with "error":true, "code":"timeout", "retryable":true. Expiry and retryable errors wait 30 then 60 seconds, then fall back to manual after attempt three. Set retryable false to go directly to manual. The server stores suggestions separately from human edits.

## Recovery rehearsal

Run node --test family/test.js from the repository root. The synthetic test reconstructs interrupted on-disk states, restarts, copies a stopped database and originals to isolation, verifies every checksum, corrupts a test copy and detects the mismatch. It restarts without capture settings to check legacy access. This does not prove NAS durability.

For a real rehearsal, stop leasing, stop the service and snapshot the whole SQLite directory, originals (including partial files) and protected configuration together. Restore to isolated paths with no worker or SMTP traffic. On a disposable copy open the restored database using DatabaseSync and call captureStore(db, restoredOriginals).verify() from store.js before serving traffic. Startup reconciles staged rows. Any missing or mismatched committed file blocks acceptance. For rollback, stop writes, preserve the failed set, remove both switches and restart the previous application against compatible data. The new tables are additive. Never delete pending work to roll back.
