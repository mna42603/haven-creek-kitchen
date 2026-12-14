# Farm Kitchen • desktop pilot

This branch is for local testing. Keep production, NAS services and GitHub Pages unchanged. Do not use this as a server for phones or family accounts. Anyone who can read the console can use the test logins. Use synthetic recipes only.

## Start on Windows

1. Extract the GitHub ZIP into a new folder on the local desktop computer. Use an ordinary Windows account. Avoid shared or synchronized folders.
2. Use an existing Node.js 24 installation. If another version is installed, leave it alone. Extract the official Node.js 24 Windows x64 ZIP into a separate folder and place its contents in runtime next to Start-Farm-Kitchen.cmd so runtime/node.exe exists. No global installation, npm install, Docker, Python, Ollama, NAS, proxy, SMTP or administrator rights are needed.
3. Open Start-Farm-Kitchen.cmd. The app listens only at http://127.0.0.1:43810/ and opens the default browser. If that port is occupied, leave the other service alone. If the browser does not automatically open, use the address printed in the console after a successful launch.
4. Enter owner@example.invalid and request a PIN. Read the six digits in the local console. Keep the window open. Press Ctrl+C to stop. No email is sent.
5. Use a separate browser profile to sign in as reviewer@example.invalid in the same household. Use neighbor@example.invalid in another profile for an independent household. Check the console for each account's PIN.

## Smoke test

- Add a synthetic two-sided card, save it and reopen after restarting. Confirm page order. The optional local print reader can miss amounts. Worker-based handwriting recognition is disabled.
- Assign a review, correct an amount and recheck the new revision. A conflicting exact quantity should be refused. For ranges or complicated quantities choose a manual check. Keep unsure readings pending.
- Revoke the reviewer. Approve the revision and verify it remains private until explicitly published to the local family cookbook. Confirm independent meal plans in both test households.
- Use browser device emulation for phone layouts. This build does not expose a phone camera over the network.

## Data and rollback

SQLite and uploaded originals live in %LOCALAPPDATA%\FarmKitchen\DesktopPilot-v1 outside the extracted folder. Some drafts and browser preferences also live in the browser profile. Do not reuse a production profile or database. Test data persists between starts. Close the app before copying the entire data folder to another local location for a backup. Keep the previous extracted release and its matching data copy. Stop the pilot and reopen the previous release with its compatible data if needed. Never run two copies against one database. No scheduled startup or firewall change is involved.

## Integration checkpoint

See #38. This snapshot combines #31, #34, #35, #37 and test/support changes from #29, #30 and #36 with a local launcher and a measurement consistency check. It does not merge the source PRs into main. Test on Windows before reporting physical acceptance. Linux validation uses Node 24, Chromium emulation and synthetic inputs. Run node --test family/desktop.test.mjs with the pilot stopped to verify local sign-in, isolation and restart persistence.
