# Kitchen and Hearthland interaction standards

Kitchen keeps the Haven Creek Farm masthead, palette, editorial type and portrait title. Share interaction rules without importing the React shell or loading external assets. The GitHub Pages site works independently.

## Sources and scope

- [Hearthland #295](https://github.com/mna42603/Homestead_OS/issues/295) records the accepted [phone rules at 7d6e947](https://github.com/mna42603/Homestead_OS/blob/7d6e947/src/mobileInteractionContracts.css). Its cumulative PR #327 closed unmerged. Treat this revision as a reference, not a runtime dependency.
- [Accessible design #133](https://github.com/mna42603/Homestead_OS/issues/133) sets the accessibility goal. Static checks alone cannot establish conformance.
- [Shared display #115](https://github.com/mna42603/Homestead_OS/issues/115) and [mobile #98](https://github.com/mna42603/Homestead_OS/issues/98) cover future platform capabilities. Responsive layouts do not grant shared device permissions or provide offline synchronization.

## Implementation

Through 620 CSS pixels, use the seven phone tokens in mobileInteractionContracts.css. Keep native zoom enabled, labels visible, keyboard focus apparent and controls reachable without hover. On tall phones the existing five destinations move to the bottom edge. Short viewports retain inline navigation. Keep the title-only portrait masthead. Above 620px any coarse pointer selects a Kitchen-specific 48px control minimum. Preserve desktop density on fine pointers.

Kitchen does not provision devices or identities. A future wall mode needs an authorized display profile, minimal visible data, explicit permission for each action, attribution and revocation. Never expose original documents, review notes or account settings on a household screen by default. Reuse the authoritative meal plan. Never create a separate editable kiosk calendar.

## Verification

Run node responsive.test.cjs for static checks. Before releasing, check 320×800, 390×844, 768×1024, 1024×768 and 1440×900 plus portrait and landscape wall screens. Verify 200% zoom, long titles, focus after batch changes, Today, More and Escape, keyboard-only navigation, reduced motion, forced colors, dialog scrolling, phone keyboards and safe-area insets. Check computed sizes and horizontal overflow on real devices. Test source attachment and shopping without hover.
