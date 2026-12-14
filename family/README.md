# Family Kitchen pilot

Run a single Node 24 process on a private server behind an HTTPS reverse proxy. The static GitHub Pages edition remains a separate, browser-only planner. Changes here neither publish family details to Pages nor migrate any previous local plan.

## Setup

1. Use a dedicated origin at the root of a domain. Forward the original Host header, disable proxy caching and access-log body capture, and rate-limit /pin and /verify per client IP. Only expose the HTTPS proxy. Bind the service to loopback on the same host.
2. Save a private configuration outside the checkout, readable only by the service account. Use a dedicated SMTP account. Never commit real settings, addresses or databases. The example domains are placeholders.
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
    {"id":"a","name":"Alex","email":"alex@example.invalid","admin":true},
    {"id":"b","name":"Sam","email":"sam@example.invalid"},
    {"id":"c","name":"Jamie","email":"jamie@example.invalid"}
  ],
  "groups":[{"id":"farm","name":"Farm household","members":["a","b"]}],
  "legacyContributor":"b"
}
```

## Access and behavior

- Add or revoke users and change groups in the private roster, then restart. Never reuse user or group IDs. Restart clears sessions and outstanding codes. Addresses must be distinct. The one-time six-digit PIN expires after ten minutes or five attempts. Requests are limited per address and globally. A session lasts twelve hours. No wedding credentials or accounts are shared.
- Everyone starts in their personal planner. Use the selector in Meal Plans to intentionally switch to a shared calendar. Members can edit all weeks in that group. Even admins have no special planner access. Reload for updates from other devices. Concurrent changes are rejected across the whole planner. Copy unsaved edits before reloading.
- The family shares the cookbook. Set legacyContributor to the roster ID of the initial contributor or omit it to leave existing recipes unassigned. Admins can correct credits in View recipe. The original source stays separate. Use the contributor dropdown to filter.
- Scanning or manually adding a new recipe asks before sharing its text. Drafts are credited from the session and excluded from planning. Subsequent review edits and original files remain in the contributor's browser, separated by account keys. Browser storage is not a security boundary. Use separate browser profiles on shared devices for private originals. Keep backups. Publishing reviewed drafts still requires owner reconciliation into the cookbook. Remove duplicate pilot drafts during reconciliation.
- For a shared display use the sign-out button in Meal Plans or More before handing off the device. Each browser profile supports one active account. The meal planner and list are server-backed, with no offline write queue.
