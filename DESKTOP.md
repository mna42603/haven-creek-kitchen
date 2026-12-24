# Windows desktop pilot

Use only the synthetic cards in `worker/fixtures`. Anyone at the console can see the test PIN. This is an isolated test build. Keep the family service launcher, production settings, external mail and NAS untouched.

1. Extract this build into a new local folder. Use Node 24 on PATH or place a portable Node 24 at `runtime/node.exe`. The reader uses the existing Windows worker environment at `%LOCALAPPDATA%\HavenCreekWorker\venv\Scripts\python.exe` and its cached PaddleOCR models. For a first-time install see [worker setup](worker/setup/setup-windows.ps1). Complete model setup and digest checks before starting.
2. Double-click **Start-Farm-Kitchen.cmd**. Keep the console open. This explicitly enables test accounts, captures and the authenticated reader. The server listens only at http://127.0.0.1:43810. It passes the same loopback URL and a fresh random token to the child worker. No token needs copying. If the port is busy, leave the other service alone.
3. Request a PIN for `owner@example.invalid`. Read the six digits in the console. The sign-in page mentions email, but this launcher sends none unless the optional private sign-in file below is present. Open [Scan](http://127.0.0.1:43810/scan.html) in the same browser.
4. Click **Choose pictures** and select `worker/fixtures/clean_print.jpg`. Optionally add `unreadable_fraction.jpg` as the back. Enter a title and tap **Request private reader**. Wait for **Waiting for reader**. Press Enter once in the console. After **Worker replied**, use **Resume saved scan → Open draft**. Check the page order and **Needs review**. A manual fallback is a failed recognition check.
5. Open [Review](http://127.0.0.1:43810/review.html) and start a review. Assign `reviewer@example.invalid` to correct a quantity in a separate browser profile. Confirm each answer again before owner approval. Publish only to the synthetic cookbook. Sign in as `neighbor@example.invalid` in a different profile to check that plans and shopping lists stay separate.
6. Stop with Ctrl+C. This keeps test data in `%LOCALAPPDATA%\FarmKitchen\DesktopPilot-v3`. To test manual capture only, run `node family/desktop.mjs --pilot` without the reader switch. Stop before restarting or backing up. Keep this profile separate from older builds. This build uses `DesktopPilot-v3` because owner-only capture storage (#70) refuses the older `DesktopPilot-v2` captures folder. Test data from v2 is not moved. Delete `DesktopPilot-v2` yourself once you no longer need it. Sign out to clear unsaved browser drafts.

## Private email sign-in (opt-in)

Without `local-auth.json`, the pilot keeps the synthetic accounts above and prints each PIN in this console. It does not send mail, and it does not need the nodemailer package.

To use your own accounts on this PC only, put `local-auth.json` in `%LOCALAPPDATA%\FarmKitchen\DesktopPilot-v3` (the same folder as `pilot.sqlite`). The file stays on the PC. Never commit it, and never put a real address in this repository. A review build keeps using `DesktopPilot-v3-preview` and does not read `local-auth.json` at all, even if a copy is sitting in that preview folder.

On Windows the pilot refuses to start if that file is a link, is owned by another account, or grants Everyone, another account, or an app capability. A normal file you own there has only you, SYSTEM, and Administrators, so those checks pass. Other built-in groups are a warning with kinds and counts only, never account names or IDs. If the permission check itself cannot run, the pilot warns and continues. It does not change the file. On other systems the file must be readable and writable by your account only (no group or other access, and no extra hard link); otherwise the pilot refuses to start. A missing file is the synthetic pilot. A file that is a link, not a plain file, or larger than 64 KiB is refused. Adding or rejecting the file does not delete `pilot.sqlite`.

The file needs `users`, `groups`, `from` and `smtp`. At least one user has `"admin": true`. Every user is in exactly one group. `smtp.host` is required. `smtp.transport` is not accepted. The pilot checks the mail server before it listens. That check waits 15 seconds unless `smtp.connectionTimeout` sets another limit. Each PIN is sent by email and is not printed. The console then says email sign-in is enabled. From the checkout the live launcher uses, run `npm ci` in `family/` before using this file. The synthetic pilot does not need that install.

```json
{
  "from": "Farm Kitchen <kitchen@example.invalid>",
  "replyTo": "owner@example.invalid",
  "users": [
    {"id": "owner", "name": "Owner", "email": "owner@example.invalid", "admin": true}
  ],
  "groups": [
    {"id": "house", "name": "Household", "members": ["owner"]}
  ],
  "smtp": {"host": "smtp.example.invalid", "port": 465, "secure": true, "auth": {"user": "kitchen@example.invalid", "pass": "replace"}}
}
```

## Phones on your tailnet (opt-in)

This lets phones on your own Tailscale tailnet use the pilot through a tailnet-only Tailscale Serve proxy. Never use Funnel or any public link. The pilot still listens only on 127.0.0.1:43810, and the reader still reaches it over loopback.

1. Set up the proxy once, outside this repository: a Tailscale Serve **HTTPS proxy** on this desktop, port <phone-port>, forwarding to `http://127.0.0.1:43810`. Only that HTTPS proxy mode is supported. Never use TCP or TLS-terminated TCP forwarding to this port, and never point Funnel at it. Those modes don't add the headers the pilot checks, so they would let a client choose its own Host. Serve forwards the phone's Host, and the pilot refuses any other Host. Check it once: `tailscale serve status` should show an HTTPS proxy to `http://127.0.0.1:43810`, and `tailscale funnel status` should show nothing for this port.
2. Write the phone address on one line in `%LOCALAPPDATA%\FarmKitchen\DesktopPilot-v3\public-origin.txt`, in the form `https://<machine>.<tailnet-name>:<phone-port>` with your own names. Use lower case, with no path and no trailing slash. This file stays on the desktop. Never commit your tailnet name. If you used phone mode with an older build, the first `--origin-file` start copies `public-origin.txt` from `DesktopPilot-v2` once and leaves that folder unchanged.
3. Double-click **Start-Farm-Kitchen-Phones.cmd**. It runs `family\desktop.mjs --pilot --reader --auto-read --origin-file --open`. The console prints the phone address. The reader checks for queued requests every 5 seconds, one job at a time, so nobody needs to press Enter. Use `--read-interval=<seconds>` (1 to 300) to change that. Failed reads retry after a growing wait of up to 5 minutes.
4. On the phone, open the printed address and request a PIN for `owner@example.invalid`. Read the PIN in the desktop console. Then scan the synthetic cards as in steps 4 and 5 above.

Instead of the file, you can pass `--origin https://<machine>.<tailnet-name>:<phone-port>` or set `KITCHEN_PILOT_ORIGIN` for that console. Use only one of the three. The pilot refuses http (except the default loopback address), paths, queries, user names, wildcards and IP addresses.

While phone mode is on, every browser must use the phone address, including the desktop's. `http://127.0.0.1:43810` then answers only the reader's token-protected job routes. In both modes the pilot refuses Funnel requests. Without a phone address it also refuses any request that came through a proxy, so a Serve proxy left pointing at the pilot can't be used to request PINs. Sign-in cookies become `__Host-kitchen` with `Secure`. Without these options, the pilot behaves exactly as before.

## Live pilot: follow the branch without downloads (opt-in)

The live launcher keeps a git checkout of this repository up to date and restarts phone mode for you. It runs the same `family\desktop.mjs --pilot --reader --auto-read --origin-file` as **Start-Farm-Kitchen-Phones.cmd**. Set up phone mode (above) first. Git for Windows, Node.js 24 and the reader venv must already be installed. The launcher installs nothing and creates no scheduled tasks. It finds `git.exe` and `node.exe` only on PATH or in Program Files, never inside the checkout, and it runs git with no hooks and no `GIT_*` settings, fetching from the literal GitHub address.

1. One-time setup, in PowerShell: `powershell -NoProfile -ExecutionPolicy Bypass -File Setup-Farm-Kitchen-Live.ps1`. It clones the public repository into `%USERPROFILE%\hck\live` (change it with `-Path`) on `intake/38-loopback-pilot` (change it with `-Branch`). No token is needed. Running it again on that folder updates it **fast-forward only**: it refuses local edits, local commits and rewritten history, and changes nothing when it refuses.
2. Double-click **Start-Farm-Kitchen-Live.cmd** in that folder. About every 60 seconds it fetches the branch. When there is a new commit it fast-forwards, waits for a reader job in progress (up to 3 minutes), stops the pilot and its reader, checks that port 43810 is free, starts the new build in the same window, and prints the new short commit and `git log --oneline old..new`. It never merges, rebases or resets: if a tracked file was edited, or the branch history was rewritten, it says so, changes nothing and keeps running the current build. If a build fails to start, it prints the error, keeps watching and retries every 5 minutes. If the launcher's own files change, it asks you to close and restart the window. Ctrl+C or closing the window stops everything.
3. The running build shows as **Build <short commit>** in the More menu and footer.
4. **Opening the kitchen in a browser:** when phone mode is on (the live launcher always uses it), `http://127.0.0.1:43810` returns **403** in the browser. Open the tailnet HTTPS link on port <phone-port> instead, for example `https://<desktop-tailnet-name>:<phone-port>`, on the desktop and on phones. The loopback port then answers only the reader's job requests.

Follow mode runs whatever reaches the followed branch, so that branch is the gate. Protect it (pull requests with a review by someone other than the author, and the required checks) before leaving the launcher running unattended. That is a repository setting for the owner.

### Previewing a pull request or another branch (unreviewed code)

`Start-Farm-Kitchen-Live.cmd -PR <number>` or `-Branch <name>` runs code that has **not been reviewed**, as your Windows user. It can read what you can, and since it is the code under test, it decides its own safety checks (loopback bind, Host and Origin, proxy refusals). Only use it for this team's work. Do not run an untrusted `-PR` or `-Branch` preview while `local-auth.json` holds real credentials: that code runs as your Windows user and can read the file. Branch protection on the followed branch is what guards that secret for the live launcher.

- **Same repository only.** For `-PR`, the launcher asks the public GitHub API (no sign-in) about the PR and refuses it unless both its branch and its target are in `mna42603/haven-creek-kitchen`. It refuses forks, closed PRs, and any fetched commit that differs from the one GitHub reports.
- **Drafts are refused** unless you add `-AllowDraft`.
- **You confirm every run.** The console shows the PR number, title, author, draft flag and full commit (for `-Branch`: the branch, the last commit's author and subject, and the full commit). Type the PR number (or the branch name) to run it. Anything else, or no console, cancels and nothing runs.
- **No unattended updates.** It keeps running the confirmed commit. When the PR or branch gets a new commit, it prints "New commit … by … Restart this window to review and run it." If the PR is closed, leaves the repository, or its history is rewritten, the preview stops.
- **Marked as unreviewed.** The window title reads `UNREVIEWED CODE: PR #<n> <commit>` and the More menu shows **Review build (unreviewed)**.
- **Separate data.** Previews run from a separate folder next to the checkout (`<checkout>-review`, removed when you stop) and keep their data, sign-ins and captures in `%LOCALAPPDATA%\FarmKitchen\DesktopPilot-v3-preview`, never in your real `DesktopPilot-v3` folder. The launcher copies only `public-origin.txt` across. Phones sign in to the preview separately. Code older than this separate folder is refused. This protects against accidents, not against a PR written to do harm.

### Status and sign-ins

The launcher writes `live-status.json` in the data folder in use: `%LOCALAPPDATA%\FarmKitchen\DesktopPilot-v3`, or `DesktopPilot-v3-preview` for previews (read it with `Get-Content`). It holds the commit, mode, server and reader state, the last reader job's timing and engines, whether the vision reader took part, and the last update check and its result. It never holds tokens, PINs, emails, addresses or recipe text.

Phone sign-ins now survive restarts of the desktop pilot. The pilot database keeps a SHA-256 of each sign-in cookie (never the cookie or a PIN) with its original 12-hour end. Signing out, removing a member, and expiry still end a sign-in, across restarts too. A build that changes the session version signs every phone out. To sign every phone out yourself, stop the pilot and delete `pilot.sqlite` in that folder; that also clears the pilot's synthetic data.

On Windows the app does not trust permissions inherited from `%LOCALAPPDATA%`. When it creates `DesktopPilot-v3` or `DesktopPilot-v3-preview`, it sets the new folder's own permissions: inheritance off, and full control for you, SYSTEM and Administrators only (#102). Files the pilot writes there get the same. At each start the pilot checks its folder and prints a warning if it is a link, is owned by another account, or gives access to anyone else. The warning shows only kinds and counts, never account names or IDs. The app never changes an existing folder; fixing one is a manual step for the owner. The `captures` folder keeps its stricter owner-only check (#70).

## Checks

From the repository root, `node --test family/desktop.test.mjs` tests console delivery, manual mode and restart with disposable data. On Linux it also runs phone mode with a stand-in worker. It checks exact Host and Origin, Secure cookies, manual and auto reading and backoff, and that the worker token never appears in argv or console output. On Linux with Python 3.12 and the worker development lock installed, set `KITCHEN_TEST_PYTHON=1` to add a local worker round trip with a synthetic native-text PDF. That check bypasses image recognition. The Windows JPEG run is still required. The production launcher does not import or enable this test mode.
