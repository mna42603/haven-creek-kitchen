# Kitchen identity contract

Versioned Homestead OS identity mapping for Haven Creek Kitchen. Standalone email and PIN sign-in stays the default. SSO and display grants stay off until private config enables them.

See [docs/identity-contract.md](../../docs/identity-contract.md) for the field map, grant exchange, linking rules, and security review notes for #138.

## Flags

```json
{
  "identity": {
    "sso": {
      "enabled": false,
      "issuer": "homestead-os",
      "macKey": "replace-with-a-private-mac-key-of-32-plus-chars"
    },
    "display": { "enabled": false }
  }
}
```

`identity.sso.enabled` must be true before any grant is accepted. `identity.display.enabled` stays false until #138 display access is verified. Query strings, cookies, and Referer cannot turn either flag on.

Keep `macKey` in private config only. Never commit a real key.
