# Shared identity contract (v1)

Issue: [#137](https://github.com/mna42603/haven-creek-kitchen/issues/137).  
Consumers: Kitchen runtime and [#138](https://github.com/mna42603/haven-creek-kitchen/issues/138) display shell.  
Aligned with Homestead OS [#359](https://github.com/mna42603/Homestead_OS/issues/359) and [#361](https://github.com/mna42603/Homestead_OS/issues/361).

This contract is renderer-independent. Kitchen remains usable with standalone email and PIN sign-in when Homestead OS is absent. SSO and display grants stay off until private config enables them.

## Defaults

| Flag | Default | Effect |
| --- | --- | --- |
| `identity.sso.enabled` | `false` | Grant exchange, directory, revoke, link, unlink and recover stay off. |
| `identity.display.enabled` | `false` | Display grants are refused even when SSO is on. Keep this off until #138 is verified. |

Query strings, cookies and `Referer` cannot enable either flag.

## Stable identifiers

Homestead OS owns `householdId`, `memberId`, `deviceId`, `sessionId` and `displayId`. Kitchen owns `kitchen_member_id`, household `space` (`group-…`) and contributor credits. Email is a standalone sign-in attribute only. Matching email never merges accounts.

A person who belongs to two Homestead households keeps two Kitchen memberships. The grant names one household. The session cannot read or write the other household.

## Roles

| Homestead role | Kitchen effect |
| --- | --- |
| `owner` | Household owner. May manage members. |
| `parent` | Household planner. Cannot manage members. |
| `member` | Household planner. Cannot manage members. |
| `restricted` | Read household plan and recipes. Writes and scan/review deep links are denied. |
| `display` | View-only enrolled panel. Shared suite status only. Never inherits owner access. |

Site admin and View As stay Kitchen controls. Audit rows keep the real actor and the effective member.

## Grant exchange

`POST /api/identity/exchange` accepts JSON `{grant, deviceId?, householdId?, next?}`.

The grant is `base64url(canonical JSON) + "." + base64url(HMAC-SHA256)`. Required claims: `v=1`, `iss`, `aud=haven-creek-kitchen`, `jti`, `iat`, `exp`, `typ` (`personal` or `display`), `householdId`, `role`, `deviceId`, `sessionId`, `entitlements`, `revision`. Personal grants also require `memberId`. Display grants require `displayId`. Lifetime is at most 120 seconds.

Kitchen checks MAC, issuer, audience, protocol version, expiry, nonce replay in SQLite, device, household, current directory role and entitlement. A successful exchange mints a normal Kitchen session cookie. The grant, PIN, cookie and private state never appear in the URL. `next` may be only `/`, `/plan`, `/scan.html`, `/review.html` or `/print.html`. Any other redirect field is rejected.

`POST /api/identity/directory` and `POST /api/identity/revoke` accept a signed `notice`. Directory revision is monotonic. Revocation is stored in SQLite so a session revoked during an outage is refused on reconnect.

## Linking

A verified standalone session may `POST /api/identity/link` with explicit `householdId` and `memberId`. Supplying `email` is refused. Collisions (Homestead member already linked, or Kitchen member already linked elsewhere) return `409` and write a review row. `POST /api/identity/unlink` restores standalone PIN access and keeps contributor credits, meal plans, shopping lists and server drafts. `POST /api/identity/recover` restores the previous explicit pair when it is still free.

Homestead-native members with no prior Kitchen account receive a Kitchen membership keyed by the Homestead IDs. That path still never matches an existing Kitchen account by email.

## Request authorization

Every request re-checks the live Kitchen member, household, identity revision, role, device, display lock and revocation list. A mid-session role downgrade takes effect on the next request. App opt-out (`kitchenEnabled: false`) ends the session. Sensitive membership changes require verification newer than ten minutes.

Personal sessions and display sessions stay separate. A display session may read `GET /api/suite/status?view=shared` and `GET /me`. Planner pages, recipes, captures and writes are denied.

Sign-out clears the Kitchen session, notifies other tabs on `kitchen-session`, and clears local draft caches, resume hints and private views. Server originals and drafts stay in owner-retained storage.

## Field ownership, retention and invalidation

| Field | Owner | Scope | Retention | Invalidation |
| --- | --- | --- | --- | --- |
| Homestead household/member/device/session IDs | Homestead OS | Grant and directory | Directory row until replaced | New directory revision or revocation |
| Kitchen member ID, email, household space | Kitchen | Standalone roster | SQLite `members` | Member removal |
| Link pair | Kitchen after explicit opt-in | One Kitchen member to one Homestead household/member | Until unlink | Unlink, collision, recovery |
| Grant `jti` | Homestead OS issuer | Single exchange | Until `exp` plus 60s | First successful or attempted consume |
| Kitchen session cookie | Kitchen | Browser | 12 hours | Logout, expiry, revoke, role/app loss |
| Role and entitlements | Homestead OS directory | Current request | Directory revision | Role change, opt-out, lock |
| Display approval and lock | Homestead OS | Display grants | Directory flags | Lock, unapprove, `#138` flag off |
| Contributor credit, plans, lists, server drafts | Kitchen | Household | Until owner deletion policy | Never cleared by sign-out |
| Local draft caches and resume hints | Browser | Device | Until sign-out or context change | Sign-out, household switch, display loss |
| View As actor and effective member | Kitchen | Admin session | Audit log | Stop, logout, admin loss |
| `macKey` | Private config | Server only | Process lifetime | Rotate by config change; never commit |

## Security review notes

- CSRF: browser POSTs still require matching `Origin` and JSON. Authenticated writes require the session guard. Capture writes also require `X-Kitchen-Guard`. Directory and revoke are MAC-authenticated server notices.
- Replay: grant and revocation `jti` values are stored in SQLite and refused on reuse.
- Audience, issuer, expiry and protocol version fail closed.
- Display access is a separate flag and a separate grant type.
- Standalone PIN sign-in is unchanged when SSO is off.

## Regression verification

Synthetic two-household fixtures live in `family/identity/fixtures/`. Run:

```sh
node --test family/identity/identity.test.js
node --test family/test.js
```

Covered cases: standalone PIN, SSO handoff without a repeated PIN, overlapping memberships, explicit link, email-collision refusal, unlink and recovery, restricted roles, denied deep links, CSRF, replay, expiry, wrong audience/household/issuer, unsupported version, role downgrade, app opt-out, display lock, display default-off, sign-out, revocation, View As audit attribution, and local cache clearing hooks.

#138 consumes `GET /api/identity/contract`, `GET /api/identity/session` and the shared suite status view. Display sessions may also read `/display.html`, `GET /api/suite/theme` and `GET /api/suite/recipe`. Keep `identity.display.enabled` off until that display path is reviewed.
