# Windows desktop pilot

Use only the synthetic cards in `worker/fixtures`. Anyone at the console can see the test PIN. This is an isolated test build. Keep the family service launcher, production settings, external mail and NAS untouched.

1. Extract this build into a new local folder. Use Node 24 on PATH or place a portable Node 24 at `runtime/node.exe`. The reader uses the existing Windows worker environment at `%LOCALAPPDATA%\HavenCreekWorker\venv\Scripts\python.exe` and its cached PaddleOCR models. For a first-time install see [worker setup](worker/setup/setup-windows.ps1). Complete model setup and digest checks before starting.
2. Double-click **Start-Farm-Kitchen.cmd**. Keep the console open. This explicitly enables test accounts, captures and the authenticated reader. The server listens only at http://127.0.0.1:43810. It passes the same loopback URL and a fresh random token to the child worker. No token needs copying. If the port is busy, leave the other service alone.
3. Request a PIN for `owner@example.invalid`. Read the six digits in the console. The sign-in page mentions email, but this launcher sends none. Open [Scan](http://127.0.0.1:43810/scan.html) in the same browser.
4. Click **Choose pictures** and select `worker/fixtures/clean_print.jpg`. Optionally add `unreadable_fraction.jpg` as the back. Enter a title and tap **Request private reader**. Wait for **Waiting for reader**. Press Enter once in the console. After **Worker replied**, use **Resume saved scan → Open draft**. Check the page order and **Needs review**. A manual fallback is a failed recognition check.
5. Open [Review](http://127.0.0.1:43810/review.html) and start a review. Assign `reviewer@example.invalid` to correct a quantity in a separate browser profile. Confirm each answer again before owner approval. Publish only to the synthetic cookbook. Sign in as `neighbor@example.invalid` in a different profile to check that plans and shopping lists stay separate.
6. Stop with Ctrl+C. This keeps test data in `%LOCALAPPDATA%\FarmKitchen\DesktopPilot-v2`. To test manual capture only, run `node family/desktop.mjs --pilot` without the reader switch. Stop before restarting or backing up. Keep this profile separate from older builds. Sign out to clear unsaved browser drafts.

## Checks

From the repository root, `node --test family/desktop.test.mjs` tests console delivery, manual mode and restart with disposable data. On Linux with Python 3.12 and the worker development lock installed, set `KITCHEN_TEST_PYTHON=1` to add a local worker round trip with a synthetic native-text PDF. That check bypasses image recognition. The Windows JPEG run is still required. The production launcher does not import or enable this test mode.
