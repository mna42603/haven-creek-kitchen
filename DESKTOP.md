# Windows desktop pilot

Use only the synthetic cards in `worker/fixtures`. Anyone at the console can see the test PIN. This is an isolated test build. Keep the family service launcher, production settings, external mail and NAS untouched.

1. Extract this build into a new local folder. Use Node 24 on PATH or place a portable Node 24 at `runtime/node.exe`. The reader uses the existing Windows worker environment at `%LOCALAPPDATA%\HavenCreekWorker\venv\Scripts\python.exe` and its cached PaddleOCR models. For a first-time install see [worker setup](worker/setup/setup-windows.ps1). Complete model setup and digest checks before starting.
2. Double-click **Start-Farm-Kitchen.cmd**. Keep the console open. This explicitly enables test accounts, captures and the authenticated reader. The server listens only at http://127.0.0.1:43810. It passes the same loopback URL and a fresh random token to the child worker. No token needs copying. If the port is busy, leave the other service alone.
3. Request a PIN for `owner@example.invalid`. Read the six digits in the console. The sign-in page mentions email, but this launcher sends none. Open [Scan](http://127.0.0.1:43810/scan.html) in the same browser.
4. Click **Choose pictures** and select `worker/fixtures/clean_print.jpg`. Optionally add `unreadable_fraction.jpg` as the back. Enter a title and tap **Request private reader**. Wait for **Waiting for reader**. Press Enter once in the console. After **Worker replied**, use **Resume saved scan → Open draft**. Check the page order and **Needs review**. A manual fallback is a failed recognition check.
5. Open [Review](http://127.0.0.1:43810/review.html) and start a review. Assign `reviewer@example.invalid` to correct a quantity in a separate browser profile. Confirm each answer again before owner approval. Publish only to the synthetic cookbook. Sign in as `neighbor@example.invalid` in a different profile to check that plans and shopping lists stay separate.
6. Stop with Ctrl+C. This keeps test data in `%LOCALAPPDATA%\FarmKitchen\DesktopPilot-v2`. To test manual capture only, run `node family/desktop.mjs --pilot` without the reader switch. Stop before restarting or backing up. Keep this profile separate from older builds. Sign out to clear unsaved browser drafts.

## Phones on your tailnet (opt-in)

This lets phones on your own Tailscale tailnet use the pilot through a tailnet-only Tailscale Serve proxy. Never use Funnel or any public link. The pilot still listens only on 127.0.0.1:43810, and the reader still reaches it over loopback.

1. Set up the proxy once, outside this repository: Tailscale Serve on this desktop, HTTPS port 8449, forwarding to `http://127.0.0.1:43810`. Keep the default Host forwarding. With `--rewrite-host`, every phone request gets a 403.
2. Write the phone address on one line in `%LOCALAPPDATA%\FarmKitchen\DesktopPilot-v2\public-origin.txt`, in the form `https://<machine>.<tailnet-name>:8449` with your own names. Use lower case, with no path and no trailing slash. This file stays on the desktop. Never commit your tailnet name.
3. Double-click **Start-Farm-Kitchen-Phones.cmd**. It runs `family\desktop.mjs --pilot --reader --auto-read --origin-file --open`. The console prints the phone address. The reader checks for queued requests every 5 seconds, one job at a time, so nobody needs to press Enter. Use `--read-interval=<seconds>` (1 to 300) to change that. Failed reads retry after a growing wait of up to 5 minutes.
4. On the phone, open the printed address and request a PIN for `owner@example.invalid`. Read the PIN in the desktop console. Then scan the synthetic cards as in steps 4 and 5 above.

Instead of the file, you can pass `--origin https://<machine>.<tailnet-name>:8449` or set `KITCHEN_PILOT_ORIGIN` for that console. Use only one of the three. The pilot refuses http (except the default loopback address), paths, queries, user names, wildcards and IP addresses.

While phone mode is on, every browser must use the phone address, including the desktop's. `http://127.0.0.1:43810` then answers only the reader's token-protected job routes. Sign-in cookies become `__Host-kitchen` with `Secure`. Without these options, the pilot behaves exactly as before.

## Checks

From the repository root, `node --test family/desktop.test.mjs` tests console delivery, manual mode and restart with disposable data. On Linux it also runs phone mode with a stand-in worker. It checks exact Host and Origin, Secure cookies, manual and auto reading and backoff, and that the worker token never appears in argv or console output. On Linux with Python 3.12 and the worker development lock installed, set `KITCHEN_TEST_PYTHON=1` to add a local worker round trip with a synthetic native-text PDF. That check bypasses image recognition. The Windows JPEG run is still required. The production launcher does not import or enable this test mode.
