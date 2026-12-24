# Family Kitchen pilot

> **Deferred for the desktop pilot.** [Owner decision and priorities](https://github.com/mna42603/haven-creek-kitchen/issues/19). Do not provision, change or deploy NAS, LAN, Tailscale, SMTP or wedding services. There is no automatic restart date. Use the [desktop handoff](https://github.com/mna42603/haven-creek-kitchen/issues/38) instead.

Run a single Node 24 process on a private server behind an HTTPS reverse proxy. The static GitHub Pages edition remains a separate, browser-only planner. Changes here neither publish family details to Pages nor migrate any previous local plan.

## Setup

1. Use a dedicated origin at the root of a domain. Forward the original Host header, disable proxy caching and access-log body capture, and rate-limit /pin and /verify per client IP. Only expose the HTTPS proxy. Bind the service to loopback on the same host.
2. Save a private configuration outside the checkout, readable only by the service account. Use a dedicated SMTP account. Never commit real settings, addresses or databases. The example uses nine placeholder accounts across four households. Replace them privately and use stable IDs.
3. From the family directory run `npm ci`, `npm test`, then `KITCHEN_CONFIG=/private/kitchen.json npm start`. The service checks SMTP connectivity at startup. Ensure the database parent exists and is writable. Protect and back up the SQLite database and roster together. Scheduled encrypted backups, retention, the restore drill, and admin backup status are in [docs/backup-restore-runbook.md](../docs/backup-restore-runbook.md). Before and after an upgrade, run `node family/upgrade-guard.js pre` and `post` against `kitchen.sqlite`, the pre-upgrade backup, and a baseline manifest. Optional private config keys `backupStatusFile` (absolute path to `backup-status.json`) and `backupStaleAfterMs` let an admin read last-backup status at `/admin/backup-status`. Unauthenticated `/health` returns only `{"ok":true}`.
4. Test with a designated recipient before adding relatives. Confirm email delivery, expiration, sign-out, and independent shopping lists across two devices. Keep the original browser plan until any desired meals have been manually transferred.

```json
{
  "origin":"https://kitchen.example.invalid",
  "database":"/private/kitchen.sqlite",
  "port":3080,
  "smtp":{"host":"smtp.example.invalid","port":465,"secure":true,"auth":{"user":"replace","pass":"replace"}},
  "from":"Farm Kitchen <kitchen@example.invalid>",
  "replyTo":"owner@example.invalid",
  "users":[
    {"id": "a", "name": "Member A", "email": "a@example.invalid", "admin": true},
    {"id": "b", "name": "Member B", "email": "b@example.invalid"},
    {"id": "c", "name": "Member C", "email": "c@example.invalid"},
    {"id": "d", "name": "Member D", "email": "d@example.invalid"},
    {"id": "e", "name": "Member E", "email": "e@example.invalid"},
    {"id": "f", "name": "Member F", "email": "f@example.invalid"},
    {"id": "g", "name": "Member G", "email": "g@example.invalid"},
    {"id": "h", "name": "Member H", "email": "h@example.invalid"},
    {"id": "i", "name": "Member I", "email": "i@example.invalid"}
  ],
  "groups":[
    {"id": "house1", "name": "Household 1", "members": ["a", "b", "c", "d"]},
    {"id": "house2", "name": "Household 2", "members": ["e"]},
    {"id": "house3", "name": "Household 3", "members": ["f", "g"]},
    {"id": "house4", "name": "Household 4", "members": ["h", "i"]}
  ],
  "legacyContributor":"b"
}
```

## Access and behavior

- On first startup the private configuration seeds SQLite. The first member listed in each group becomes its owner. For a new install you can start with just one admin as the sole member of the first household. Keep the seed configuration private and stable. After startup the database controls membership. Editing the seed list does not revoke existing access. Admin privileges still require a matching configured ID and email.
- In Meal Plans or More, select **Manage household**. A site admin can open **Set up another household** and enter the household name and first owner's name and email. The owner can add or remove ordinary members only within their own home. Each person requests their own sign-in PIN. Adding a person does not send an invitation. Confirm addresses carefully because membership grants access to the shared cookbook and full household history.
- Removal revokes sessions and outstanding codes immediately. Already displayed pages can remain visible until the next check. Original files on devices and past recipe credits remain. Re-adding the same email restores its existing contributor identity. A person must be removed before joining another household. Owners and admins cannot be removed from this screen. Owner transfer is not yet supported.
- Never reuse user or group IDs. Restart clears sessions and outstanding codes. Addresses must be distinct. The one-time six-digit PIN expires after ten minutes or five attempts. Requests are limited per address and globally. A session lasts twelve hours. No wedding credentials or accounts are shared.
- Optional cloud vision fallback is off by default. When it is off, the family review screen says cloud re-read is off and keeps local reading on this computer. **Re-read with Cloud AI** appears only when the server flag is on (`cloudVision.enabled` in private config or `HCK_CLOUD_VISION_ENABLED=1`). Optional `cloudVision.dailyCap` and `cloudVision.monthlyCap` default to 20 and 200 and persist in SQLite. Restricted and display sessions cannot queue a cloud re-read. The worker still needs its own matching environment, including the OpenRouter or other allow-listed provider URL, key, fast/flagship models, and call/spend caps. Before a photo is sent, the review screen shows a notice that the private recipe photo will leave the home network. Keep keys out of git, logs, and job payloads. To roll back, turn the flag off and restart; local Ollama reading continues with no outbound cloud calls.
- Optional SMS PIN delivery uses a self-hosted gateway. Kitchen still creates the six-digit PIN. SMS is off by default. Enable it only in private config with `"sms":{"enabled":true,"provider":"rustybee","baseUrl":"https://sms.example.invalid","apiKey":"rb_test_example_key"}` or `KITCHEN_SMS_ENABLED=true`. Each signed-in member can save a phone number and choose **Email**, **Text (SMS)**, or **Both** under **Sign-in settings**. Existing members stay on email until they opt in. Phone numbers are stored in E.164 form such as `+15555550101`. An optional `allowlist` restricts SMS to those stored numbers. The sign-in page can offer **Text me a code** or **Email me a code**. The server always sends to the stored number, never to a caller-supplied phone, and it ignores a client SMS request unless that member opted in and has a valid number. Unauthenticated PIN requests return the same generic response whether or not the email or phone is known. Before every send the server checks that the configured gateway device is enabled and connected; otherwise it does not queue a message. `GET /pin/ready` caches that gateway check for 8 seconds and rate-limits unauthenticated callers per client IP. Keep the gateway URL and API key in private config. Do not put keys, raw phone numbers, or PIN text in logs or the repository. Email remains the fallback when SMS is off, the member has not opted in, the device is offline, a cap is reached, or the gateway is unavailable. Live SMS and host deployment stay gated on a separate owner decision.
- SMS environment variables, all optional. Keep real values in the private process environment, never in git.
  - `KITCHEN_SMS_ENABLED`: if this variable is set to a non-empty value, it overrides `sms.enabled` in the JSON config. `1`, `true`, `yes`, and `on` turn SMS on. `0`, `false`, `no`, `off`, and any other non-empty value turn SMS off. If the variable is unset or blank, JSON `sms.enabled: true` enables SMS and otherwise SMS stays off. To roll SMS back to email without editing JSON, set `KITCHEN_SMS_ENABLED=0` and restart.
  - `KITCHEN_SMS_BASE_URL`: gateway origin used only when JSON `sms.baseUrl` is omitted. JSON wins when present.
  - `KITCHEN_SMS_API_KEY`: gateway bearer key used only when JSON `sms.apiKey` is omitted. JSON wins when present.
  - `KITCHEN_SMS_DEVICE_ID`: gateway device id used only when JSON `sms.deviceId` is omitted. JSON wins when present.
  - `KITCHEN_SMS_ALLOWED_NUMBERS`: comma- or whitespace-separated E.164 numbers, for example `+15555550101,+15555550102`. If this variable is set to a non-empty value, it replaces JSON `sms.allowlist`. If it is unset or blank, JSON `sms.allowlist` is used. If neither is set, any stored member number may receive SMS. Invalid numbers refuse startup.
- Assign every account to exactly one household, including single-person households. The server rejects missing or duplicate assignments. All household members automatically share every week, pantry and shopping checklist. Changing membership grants access to the destination household’s entire history. Old personal pilot plans stay separate and are never copied into a household. Even admins have no special planner access. Reload for updates from other devices. Concurrent changes are rejected across the whole planner. Copy unsaved edits before reloading.
- A site admin can use **View as...** to open another member’s household view. The server stores that choice on the signed-in session, checks the real admin on every request, and shows a **Viewing as** banner with **Exit**. Start and stop are written to the audit log. Sign-out ends the session, including any view-as state.
- Optional Homestead OS suite shell stays off unless private config sets `suite.enabled` to true. Standalone Kitchen pages stay unchanged when the flag is off. Shared display uses `GET /api/suite/status?view=shared`. Management scan counts, worker state and backup diagnostics stay on `view=management` for owners and site admins.
- Optional Homestead OS SSO stays off unless private config sets `identity.sso.enabled` to true and supplies a private `macKey`. Display grants stay off unless `identity.display.enabled` is also true. Standalone email and PIN sign-in remains available. Linking a Homestead household member is explicit and never inferred from a matching email. The versioned contract is in [docs/identity-contract.md](../docs/identity-contract.md).
- The family shares the cookbook. Set legacyContributor to the roster ID of the initial contributor or omit it to leave existing recipes unassigned. Admins can correct credits in View recipe. The original source stays separate. Use the contributor dropdown to filter.
- Scanning or manually adding a new recipe asks before sharing its text. Drafts are credited from the session and excluded from planning. Subsequent review edits and original files remain in the contributor's browser, separated by account keys. Browser storage is not a security boundary. Use separate browser profiles on shared devices for private originals. Keep backups. Publishing reviewed drafts still requires owner reconciliation into the cookbook. Remove duplicate pilot drafts during reconciliation.
- For a shared display use the sign-out button in Meal Plans or More before handing off the device. Each browser profile supports one active account. The meal planner and list are server-backed, with no offline write queue.

## Optional container deployment

Use a clean checkout on the host. Keep the real settings file outside the build context and readable by container UID 1000 only. Set database to /data/kitchen.sqlite and port to 3080. Named volumes hold the database, originals, manifests, and a capture directory outside the site. Leave captureDirectory and workerToken out of the checkout. Set them only in the private config, and leave both unset to keep storage and the worker off. Review routes stay off unless private config also sets `enableReviews: true`. Publication additionally requires `enablePublication: true`. Back the volumes up before updates. Never run compose down with the volumes flag. Install, backup, restore, upgrade, rollback and uninstall for the Synology are in [docs/synology-family-service.md](../docs/synology-family-service.md). Do not publish host ports 80, 443, 5000 or 5001, and do not use host networking or privileged mode.

From the checkout root run the following with the real private path.

```sh
export KITCHEN_CONFIG=/private/kitchen.json
docker compose -f family/compose.yaml up -d --build
docker compose -f family/compose.yaml logs --tail 30 kitchen
```

Keep the HTTPS proxy on the same host pointed to 127.0.0.1 port 3080. Preserve the public Host header and disable caching. Test the sign-in page, delivery to a designated account, and isolation across two households before onboarding others. The container needs outbound TLS to the SMTP server.
