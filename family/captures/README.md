# Private capture v1

For the [desktop pilot](../../AGENTS.md), keep one Node 24 process, SQLite, private originals, the worker and any local models on the same Windows PC. Leave `KITCHEN_BIND` unset. Use only IPv4 loopback at `http://127.0.0.1:43810` with synthetic captures, test accounts and console PINs. Follow [#38](https://github.com/mna42603/haven-creek-kitchen/issues/38) for desktop integration. The HTTPS/SMTP launcher and Compose files are for future staging. Keep the NAS, shared services, external mail and LAN or public listeners disabled for this pilot.

Both features default off. Set **captureDirectory** to an absolute, private local directory outside the site and keep the database outside the site too. To enable worker routes, configure the same dedicated **workerToken** on both ends, generated from at least 32 random bytes. Remove or rotate it and restart to revoke access. Keep host, port and lease checks enabled. Never log bodies, credentials, filenames or lease headers. Uploads are buffered up to 12 MiB each and signature checked only. Keep real family data out until Windows permissions, junction safety (#62), cleanup, capacity and restore have been independently verified.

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
3. POST /internal/jobs/{id}/result using the lease and ordered hashes, including repeats for shared inputs. Example below uses a placeholder digest. Send identical JSON on retry, including key order. The same successful result returns 200, a conflict or stale lease returns 409. Optional metadata includes pipeline, resultId, engines, pages and timingMs. Confident readings can have a null or omitted `reason`. Uncertain readings require a string reason. Use raw null with abstain and uncertain true when unreadable. Both box and crop are normalized original [x,y,width,height] before rotation.

```json
{"lease":"opaque","version":2,"hashes":["sha256-placeholder"],"pipeline":"v1","resultId":"00000000-0000-4000-8000-000000000001","evidence":[{"pageId":"front","box":[0,0,1,1],"raw":"1/2","alternatives":[],"engine":"mock/1","uncertain":true,"reason":"blur"}]}
```

For errors replace evidence with "error":true, "code":"timeout", "retryable":true. Expiry and retryable errors wait 30 then 60 seconds, then fall back to manual after attempt three. Set retryable false to go directly to manual. The server stores suggestions separately from human edits.

## Recovery rehearsal

Run node --test family/test.js from the repository root. The synthetic test reconstructs interrupted on-disk states, restarts, copies a stopped database and originals to isolation, verifies every checksum, corrupts a test copy and detects the mismatch. It restarts without capture settings to check legacy access. The worker regression replays a synthetic result with a fresh lease. To regenerate the fixture with the worker development dependencies installed, run `python family/fixtures/record-worker-result.py` from the repository root. It runs the Python worker with a scripted recognition engine and records its POST to the loopback mock. Use the separate recognition benchmark to measure OCR accuracy.

For a real rehearsal, stop leasing, stop the service and snapshot the whole SQLite directory, originals (including partial files) and protected configuration together. Restore to isolated paths with no worker or SMTP traffic. On a disposable copy open the restored database using DatabaseSync and call captureStore(db, restoredOriginals).verify() from store.js before serving traffic. Startup reconciles staged rows. Any missing or mismatched committed file blocks acceptance. For rollback, stop writes, preserve the failed set, remove both switches and restart the previous application against compatible data. The new tables are additive. Never delete pending work to roll back.

## Private retention and removal

Keep scans and drafts until their owner deletes them. Nothing expires by age. In the private scanner use **Resume saved scan**, select a draft, choose **Delete saved scan** and confirm. Save other edits first. This permanently removes the selected private scan, originals, jobs, reviewer access, answers and revision history from the live service. Published cookbook editions, credited dish photos, other household plans and shopping lists remain. Other devices and downloaded copies are outside server control. Sign out of shared browsers to clear their working copies.

The owner sends `DELETE /api/captures/{id}` with the current version as JSON, the same Origin and X-Kitchen-Guard as other private writes. A stale version returns 409. Missing, already deleted and unauthorized captures return 404. The service commits access removal and a file cleanup receipt together before unlinking. A 200 confirms removal. A 202 means access is gone and file cleanup needs attention. Check storage access and restart. Startup reconciles staged uploads first, then retries only files matched by ID and checksum to a durable receipt. Unknown files are left alone for private operator review.

Backups remain point-in-time copies and may contain deleted material. Restore only in isolation. Reconcile deletions before allowing access again. During rollback keep the database and capture directory together and retain cleanup receipts for retry on the new version. This is application-level removal, with no guarantee of forensic erasure.
