# Family Kitchen pilot

> **Deferred for the desktop pilot.** [Owner decision and priorities](https://github.com/mna42603/haven-creek-kitchen/issues/19). Do not provision, change or deploy NAS, LAN, Tailscale, SMTP or wedding services. There is no automatic restart date. Use the [desktop handoff](https://github.com/mna42603/haven-creek-kitchen/issues/38) instead.

Run a single Node 24 process on a private server behind an HTTPS reverse proxy. The static GitHub Pages edition remains a separate, browser-only planner. Changes here neither publish family details to Pages nor migrate any previous local plan.

## Setup

1. Use a dedicated origin at the root of a domain. Forward the original Host header, disable proxy caching and access-log body capture, and rate-limit /pin and /verify per client IP. Only expose the HTTPS proxy. Bind the service to loopback on the same host.
2. Save a private configuration outside the checkout, readable only by the service account. Use a dedicated SMTP account. Never commit real settings, addresses or databases. The example uses nine placeholder accounts across four households. Replace them privately and use stable IDs.
3. From the family directory run `npm ci`, `npm test`, then `KITCHEN_CONFIG=/private/kitchen.json npm start`. The service checks SMTP connectivity at startup. Ensure the database parent exists and is writable. Protect and back up the SQLite database and roster together.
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
- Optional cloud vision fallback is off by default. The family review screen hides **Re-read with Cloud AI** unless the server flag is on (`cloudVision.enabled` in private config or `HCK_CLOUD_VISION_ENABLED=1`). The worker still needs its own matching environment, including the provider URL, key, model, and call caps. Before a photo is sent, the review screen shows a notice that the private recipe photo will leave the home network. Keep keys out of git, logs, and job payloads. To roll back, turn the flag off and restart; local Ollama reading continues with no outbound cloud calls.
- Optional SMS PIN delivery uses a self-hosted gateway. Kitchen still creates the six-digit PIN. SMS is off by default. Enable it only in private config with `"sms":{"enabled":true,"provider":"rustybee","baseUrl":"https://sms.example.invalid","apiKey":"rb_test_example_key"}` or `KITCHEN_SMS_ENABLED=true`. Configure phone numbers on authorized household members only, in international format such as `+15555550101`. An optional `allowlist` restricts SMS to those stored numbers. The sign-in page can offer **Text me a code** or **Email me a code**. The server always sends to the stored number, never to a caller-supplied phone. Before every send the server checks that the configured gateway device is enabled and connected; otherwise it does not queue a message. Keep the gateway URL and API key in private config. Do not put keys, raw phone numbers, or PIN text in logs or the repository. Email remains the fallback when SMS is off, the device is offline, a cap is reached, or the gateway is unavailable. To roll back, set `"enabled":false` or unset `KITCHEN_SMS_ENABLED` and restart; sign-in returns to email with no code change. Live SMS and host deployment stay gated on a separate owner decision.
- Assign every account to exactly one household, including single-person households. The server rejects missing or duplicate assignments. All household members automatically share every week, pantry and shopping checklist. Changing membership grants access to the destination household’s entire history. Old personal pilot plans stay separate and are never copied into a household. Even admins have no special planner access. Reload for updates from other devices. Concurrent changes are rejected across the whole planner. Copy unsaved edits before reloading.
- A site admin can use **View as...** to open another member’s household view. The server stores that choice on the signed-in session, checks the real admin on every request, and shows a **Viewing as** banner with **Exit**. Start and stop are written to the audit log. Sign-out ends the session, including any view-as state.
- The family shares the cookbook. Set legacyContributor to the roster ID of the initial contributor or omit it to leave existing recipes unassigned. Admins can correct credits in View recipe. The original source stays separate. Use the contributor dropdown to filter.
- Scanning or manually adding a new recipe asks before sharing its text. Drafts are credited from the session and excluded from planning. Subsequent review edits and original files remain in the contributor's browser, separated by account keys. Browser storage is not a security boundary. Use separate browser profiles on shared devices for private originals. Keep backups. Publishing reviewed drafts still requires owner reconciliation into the cookbook. Remove duplicate pilot drafts during reconciliation.
- For a shared display use the sign-out button in Meal Plans or More before handing off the device. Each browser profile supports one active account. The meal planner and list are server-backed, with no offline write queue.

## Optional container deployment

Use a clean checkout on the host. Keep the real settings file outside the build context and readable by container UID 1000 only. Set database to /data/kitchen.sqlite and port to 3080. Named volumes hold the database, originals, manifests, and a capture directory outside the site. Leave captureDirectory and workerToken out of the checkout. Set them only in the private config, and leave both unset to keep storage and the worker off. Back the volumes up before updates. Never run compose down with the volumes flag. Install, backup, restore, upgrade, rollback and uninstall for the Synology are in [docs/synology-family-service.md](../docs/synology-family-service.md). Do not publish host ports 80, 443, 5000 or 5001, and do not use host networking or privileged mode.

From the checkout root run the following with the real private path.

```sh
export KITCHEN_CONFIG=/private/kitchen.json
docker compose -f family/compose.yaml up -d --build
docker compose -f family/compose.yaml logs --tail 30 kitchen
```

Keep the HTTPS proxy on the same host pointed to 127.0.0.1 port 3080. Preserve the public Host header and disable caching. Test the sign-in page, delivery to a designated account, and isolation across two households before onboarding others. The container needs outbound TLS to the SMTP server.
