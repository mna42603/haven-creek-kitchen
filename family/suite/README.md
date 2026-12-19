# Kitchen suite shell and status card

Optional Homestead OS add-on shell for Kitchen. Standalone Kitchen stays the default.

## Server config

Suite mode is enabled only from private server config. Query strings, cookies and `Referer` cannot turn it on.

```json
{
  "suite": {
    "enabled": true,
    "homeHref": "/",
    "basePath": "/kitchen/",
    "apps": [
      { "id": "pantry", "label": "Pantry", "href": "/pantry/" },
      { "id": "garden", "label": "Garden", "href": "/garden/" },
      { "id": "haven-view", "label": "Haven View", "href": "/haven-view/" }
    ]
  }
}
```

`homeHref`, `basePath` and each app `href` must be allowlisted relative paths: `/`-prefixed, never `//`, `http:`, `javascript:` or `data:`. Invalid suite config falls back to standalone with no error page.

When enabled, Kitchen HTML pages (`/`, `/scan.html`, `/review.html`) render a top-level suite rail. Kitchen is never iframe-embedded. `frame-ancestors 'none'` stays in place.

## Status endpoint

`GET /api/suite/status?view=shared`  
`GET /api/suite/status?view=management`

- Authenticated Kitchen session required. `401` / `403` return no Kitchen data.
- Unknown `view` returns `400`. Omitted `view` defaults to `shared`.
- `view=management` requires a household owner or site admin.
- Every response sends `Cache-Control: private, no-store`.
- The endpoint is read-only.

Shared view returns only `contractVersion`, `app`, `generatedAt`, `freshUntil` and `meal`.

Management view adds `service`, `grocery.needed` (count only), household `scans.counts`, and relative `actions`.

Never included: drafts, source photos, extracted text, shopping item names, contributor or member names, session details, hostnames, file paths, tokens or worker addresses.

Synthetic shared example:

```json
{
  "contractVersion": 1,
  "app": { "id": "kitchen", "name": "Kitchen", "href": "/kitchen/" },
  "generatedAt": "2026-12-19T19:30:00.000Z",
  "freshUntil": "2026-12-19T19:35:00.000Z",
  "meal": {
    "day": "2026-12-19",
    "dinner": { "title": "Classic Pot Roast with Carrots and Onions", "serves": 6, "image": "/kitchen/assets/recipes/classic-pot-roast-with-carrots-and-onions-640.webp" },
    "state": "planned"
  }
}
```

On service error: `{ "contractVersion": 1, "service": { "health": "unavailable" } }` with status `503`.

## Status card

Homestead OS can load `/family/suite/suite-card.css` and `/family/suite/suite-card.js`, then:

```js
SuiteCard.render(document.getElementById('kitchen-card'), {
  view: 'management',
  payload,
  signedIn: true,
  reachable: true,
  compact: false
})
```

Card states: normal (`Up to date`), processing (`Reading recipes`), scanner offline, stale, unreachable, signed out, disabled, and shared meal-only view. Status is shown with text and an icon, never color alone.
