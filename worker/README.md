# Local recognition worker (#23)

Part of the [family recipe intake pilot](../docs/recipe-intake.md) ([tracker #19](https://github.com/mna42603/haven-creek-kitchen/issues/19)). The worker runs on the family desktop, pulls leased page images from the private family service over an authenticated outbound connection, and returns **region-level suggestions with explicit abstentions**. It never approves, edits, or publishes a recipe. Manual capture and transcription never wait on it.

**Desktop pilot.** See [#19](https://github.com/mna42603/haven-creek-kitchen/issues/19) and [the synthetic Windows results](https://github.com/mna42603/haven-creek-kitchen/issues/23). Verify the real loopback job flow separately under [#38](https://github.com/mna42603/haven-creek-kitchen/issues/38). Keep recognition off by default. Enable it only for an explicit local test using a dedicated, revocable worker token. Use a single job at a time. Keep original files and telemetry private. No real family photos until #62 is independently verified and private testing is cleared.

**Loopback bind.** For this pilot, leave `KITCHEN_BIND` unset. It defaults to `127.0.0.1`. Never set it to `0.0.0.0`, `::`, or a LAN address. The [#38](https://github.com/mna42603/haven-creek-kitchen/issues/38) launcher listens only at `http://127.0.0.1:43810`. Any access from off the desktop is decided by the owner and the team lead. It goes tailnet first, then a LAN-only port with a token plus an IP allowlist, and never the public reverse proxy. The HTTPS reverse-proxy text in the deferred runbooks does not apply until that decision.

## Layout

| Path | Purpose |
|---|---|
| `hck_worker/preprocess.py` | OpenCV: decode limits, manifest crop/rotation, shadow removal, deskew, binarize, line regions, strike-through and illegible-mark detection. Every derived image keeps a matrix back to original pixels. |
| `hck_worker/engines/` | Adapters: `native_pdf` (embedded PDF text first), `paddle` (PaddleOCR), `ollama_vision` (local vision model, loopback only), `mock` (tests). |
| `hck_worker/four_pass.py` | Four-pass handwriting reader: whole-page transcription, structured JSON, second-model quantity check, and a conditional zoomed-crop fraction check. |
| `hck_worker/cloud_vision.py` | Optional OpenAI-compatible vision adapter. Off unless `HCK_CLOUD_VISION_ENABLED=1`. Default route is OpenRouter. Caller supplies the prompt, images, and optional JSON schema. |
| `hck_worker/fusion.py` | Combines independent readings: quantity disagreement, noise, low confidence, and illegible marks become flags or abstentions. Never a guess. |
| `hck_worker/evidence.py` | Evidence record: `pageId, box [x,y,w,h] normalized to the original, raw, alternatives, engine, uncertain, reason, confidence, kind, struck, abstain, cropRef`. |
| `hck_worker/storage.py` | Write-once, read-only originals (by SHA-256), a separate derived-crop store, and a per-attempt temp folder that is always deleted. |
| `hck_worker/client.py`, `worker.py` | Outbound job client and lease → recognize → result loop with a crash-safe journal. |
| `hck_worker/netguard.py` | In-process guard: during recognition, sockets may only connect to loopback (and the job client only to its configured server). |
| `fixtures/` | Frozen **synthetic** pages, `truth.json`, and `generate.py`. No family material. |
| `eval/run_eval.py` | Engine comparison on the fixtures. Writes outside the repo by default. |
| `setup/setup-windows.ps1` | Idempotent Windows setup for the desktop (PowerShell, not Git Bash). Installs a pinned pip and the hash-locked `requirements-dev.lock` / `requirements-ocr.lock` with `--require-hashes`, and checks cached models against `setup/model-digests.json` (#44). See [setup/HARDWARE-FACTS.md](setup/HARDWARE-FACTS.md). Regenerate a lock with `uv pip compile <requirements file> --universal --generate-hashes --python-version 3.12`. |
| `tests/` | pytest suite with a loopback mock of the proposed #21 server. |

## Run the tests

```sh
cd worker
python -m venv .venv && . .venv/bin/activate      # Windows: .venv\Scripts\Activate.ps1
pip install -r requirements-dev.txt                # add requirements-ocr.txt for PaddleOCR
python -m pytest -q
python eval/run_eval.py --config opencv --out /tmp/hck-eval-opencv.json
```

The tests need no models or network. PaddleOCR and Ollama run only in `eval/` and in the real worker.

## Configuration (environment only)

| Variable | Meaning |
|---|---|
| `HCK_SERVER_URL` | For the desktop pilot use `http://127.0.0.1:43810` on the same PC, the same address as the #38 launcher. Keep the address configurable. Never use a remote endpoint in this pilot. Leave `KITCHEN_BIND` unset so the server stays on its default `127.0.0.1`. Never set `KITCHEN_BIND` to `0.0.0.0`, `::`, or a LAN address. No credentials or query strings. |
| `HCK_WORKER_TOKEN` | Dedicated, revocable worker bearer token from #21. Never commit, log, or journal it. |
| `HCK_ENGINES` | `paddle`, `ollama`, or `paddle,ollama` (priority order). When `ollama` is selected and the vision model is installed, the worker uses the four-pass reader. |
| `HCK_PIPELINE` | Set to `four-pass` to request the four-pass reader even if `ollama` is omitted from `HCK_ENGINES`. |
| `HCK_OLLAMA_PORT` | Ollama port on `127.0.0.1`. Default `11434`. |
| `HCK_OLLAMA_URL` / `HCK_OLLAMA_MODEL` / `HCK_VISION_MODEL` | Optional loopback URL (overrides `HCK_OLLAMA_PORT`) / vision model tag. Default `qwen3-vl:4b-instruct`. Non-loopback URLs are refused. The worker ignores Ollama's own `OLLAMA_HOST` bind setting and never changes it. |
| `HCK_CROSSCHECK_MODEL` | Second local model for quantity/unit cross-check. Default `qwen2.5vl:7b`. If it is missing, ingredients are flagged for review and the job still finishes. |
| `HCK_OLLAMA_KEEP_ALIVE` | How long Ollama keeps the vision model loaded after a request: whole minutes, or `30m` / `1h`. Default `30m`. `-1` keeps it loaded. Invalid values use the default. |
| `HCK_STATE_DIR` | Journal folder (default `%LOCALAPPDATA%\HavenCreekWorker\worker-state` on Windows, `~/.local/state/HavenCreekWorker/worker-state` elsewhere; git-ignored). |
| `HCK_ALLOW_PUBLIC_SERVER` | Set to `1` to allow a named server that resolves to a public address. By default the worker refuses to start if the configured server resolves outside loopback, private, link-local, and RFC 6598 `100.64.0.0/10` shared address space (#58 N4). |
| `HCK_FAILURE_WARN_AFTER` | Consecutive server failures before an extra warning is logged. Default `5`. Invalid values use the default. |
| `HCK_CLOUD_VISION_ENABLED` | Optional cloud vision fallback. Default `0` (off). Local Ollama stays the default reader. No API key is required and the worker makes no outbound cloud calls while this is off. |
| `HCK_CLOUD_VISION_AUTO` | Automatic escalation for tough local reads. Default `0`. Used only when cloud fallback is enabled. |
| `HCK_CLOUD_VISION_BASE_URL` | OpenAI-compatible HTTPS base URL. Default `https://openrouter.ai/api/v1`. HTTP is refused except a loopback test override. No userinfo, query, or fragment. Redirects are refused. |
| `HCK_CLOUD_VISION_ALLOWED_HOSTS` | Comma-separated HTTPS hosts allowed for cloud vision. Default `openrouter.ai`. A host that is missing from this list fails closed. |
| `HCK_CLOUD_VISION_API_KEY` | Provider key from the local environment only. Never commit, log, or put it in a job payload. |
| `HCK_CLOUD_VISION_MODEL` | Shared model label when a tier-specific model is unset. Stored on the review as a non-secret engine label. |
| `HCK_CLOUD_VISION_FAST_MODEL` / `HCK_CLOUD_VISION_FLAGSHIP_MODEL` | Fast tier for minor ambiguity and flagship tier for cursive or nonsensical reads. Each falls back to `HCK_CLOUD_VISION_MODEL`. |
| `HCK_CLOUD_VISION_DAILY_CAP` / `HCK_CLOUD_VISION_MONTHLY_CAP` | Per-day and per-month call caps. Defaults `20` and `200`. A reached cap keeps the local reading. Counters persist in the worker state folder. |
| `HCK_CLOUD_VISION_DAILY_SPEND_CAP` / `HCK_CLOUD_VISION_MONTHLY_SPEND_CAP` | Per-day and per-month spend caps in the same units as the configured per-call costs. Defaults `5` and `40`. |
| `HCK_CLOUD_VISION_FAST_COST` / `HCK_CLOUD_VISION_FLAGSHIP_COST` | Estimated cost charged per call for each tier. Defaults `0.05` and `0.25`. |
| `HCK_CLOUD_VISION_TIMEOUT_S` | Cloud request timeout in seconds. Default `45`. |
| `HCK_CLOUD_VISION_UNCERTAINTY` | `[?]` ratio that counts as a tough local read. Default `0.35`. |
| `HCK_CLOUD_VISION_DISAGREEMENT` | Flagged quantity/unit disagreement ratio that counts as a tough local read. Default `0.34`. |
| `HCK_CLOUD_VISION_ALLOW_HTTP` | Test-only loopback HTTP override. Leave unset in normal use. |

`python -m hck_worker selftest` checks the network guard and engines; `once` runs one lease; `run` polls while idle with backoff capped at 30 s (jittered, always under the 90 s online window) and stops on 401/403. Unreachable-server errors still back off up to 5 min and reset after a successful poll. While a job is leased, a background heartbeat renews the lease about every 30 s so a long local read does not look offline.

## Server address pinning

- A named `HCK_SERVER_URL` host is resolved once at startup, and the worker only connects to those addresses on the configured port. The pinned addresses are logged once at startup.
- The server needs a fixed address. If its address changes, the worker refuses the new address (`NetworkBlocked`) and keeps backing off. Restart the worker to pin the new address (#58 N7).
- Link-local IPv6 addresses are pinned with their interface scope.
- Each request connects straight to a pinned address, so the name is not resolved again and a slow resolver cannot stall a request. The request still sends the configured name as `Host` and as the TLS server name, and the certificate is checked against that name (#79 F1).
- A link-local server may be written with an RFC 6874 zone, for example `https://[fe80::1%25eth0]:8443`. Zone names are compared by interface index (#79 F2, F3).
- Unspecified addresses (`0.0.0.0`, `::`) and 6to4 or Teredo addresses count as public and need `HCK_ALLOW_PUBLIC_SERVER=1` (#79 F4).
- RFC 6598 shared address space (`100.64.0.0/10`) counts as local and does not need `HCK_ALLOW_PUBLIC_SERVER=1`.
- If the server URL is invalid, cannot be resolved, or resolves to a refused address, the worker prints one line starting with `Cannot start the worker:` and exits with code 2 (#79 F5).
- Transport errors are logged by exception class only, for example `URLError/ConnectionResetError`. Messages, URLs and tokens are never logged.

## Safety rules enforced in code

- **Content is data.** The vision prompt asks for a literal transcription with `[?]` for unreadable characters. Requests carry no `tools`. A reply with `tool_calls` or anything other than the expected JSON is discarded as an abstention. Output is cleaned of control characters and capped.
- **No external inference by default.** The Ollama adapter accepts only `http://` loopback endpoints, bypasses proxies, and runs inside `netguard.loopback_only()`. PaddleOCR runs with model-source checks disabled after weights are cached. The job client only connects to its configured host. Optional cloud vision stays off unless `HCK_CLOUD_VISION_ENABLED=1`. When it is off, netguard still allows recognition traffic only to loopback. When it is on, one pinned `(ip, port)` for the configured HTTPS provider may be used for that request, with a timeout, a bounded response, and daily/monthly caps. A cap, timeout, or provider error keeps the local reading.
- **Cloud fallback privacy.** Automatic escalation is off unless `HCK_CLOUD_VISION_AUTO=1`. Escalation runs only for tough local reads: parse failure, missing ingredients or directions, high `[?]` ratio, or quantity/unit disagreement. Clean local reads stay local. The adapter is schema-agnostic: callers supply the prompt and optional JSON schema. A family member can also ask to re-read a scan from the review screen after a plain-English notice that the private photo will leave the home network. Each result records `readerEngine` as `local` or `cloud_fallback`, plus `readerTier` and `readerReason` when cloud fallback ran.
- **Originals stay immutable.** Downloaded bytes are verified against the leased SHA-256, stored read-only by hash, and never overwritten. Crops go to a separate store. Both live in a per-attempt temp folder that is deleted after every attempt.
- **Abstain, don't guess.** An abstention has `raw: null` and a reason. Engines disagreeing on digits/fractions, illegible marks next to a reading, struck-through text, low confidence, and gibberish are all flagged. Confidence is informational and never approval.
- **Four-pass reader.** Pass 1 transcribes each page. Pass 2 extracts structured JSON with tolerant repair. Pass 3 cross-checks quantities with a second local model. Pass 4 zooms only when an unflagged bare fraction remains. Disagreements set `uncertain` and `review_reasons` on that ingredient. A `quality` summary (`pipeline_version`, `pass2_json_status`, `flagged_ratio`, pass-3/4 counters) is stored with the result for later optional fallback decisions.
- **Recovery without duplicates.** Results are journaled with a stable `resultId` before posting and replayed byte-for-byte after a restart. A crash before journaling lets the lease expire and the job retry. Stale replays get 409 and are dropped. Results within 30 s of lease expiry are not posted.

## Known limits (honest list)

- Fixtures are rendered with handwriting-style **fonts**. That is much easier than real handwriting or cursive. Good fixture scores do **not** show real cursive accuracy. #27 must measure that on the private benchmark.
- Strike-through and illegible-mark detection are OpenCV heuristics tuned on synthetic pages. They push the worker toward abstaining. They are not a recognizer.
- Text sources (TXT/DOCX) are not handled by the worker yet. Embedded PDF text is used directly, and scan-only PDF pages are rasterized and OCR'd.
- Lease heartbeat, `resultId` and `ttlMs` are proposals on #21. The worker works without them (it stops 30 s before `expires`).
- Running as a Windows service or scheduled task is deferred until #21 lands and the owner approves the desktop setup.

## Rollback

The worker is additive (`worker/` only). To stop it, end the process or remove the scheduled task once one exists. On the server, stop leasing per #21's feature switch. Pending jobs stay queued for manual entry. Nothing on the desktop needs restoring because originals there are temporary copies.
