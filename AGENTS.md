# Farm Kitchen contributor instructions

For the intake pilot, start at [tracker #19](https://github.com/mna42603/haven-creek-kitchen/issues/19) and read [the pilot plan](docs/recipe-intake.md). For other tasks, apply the relevant repository checks below. The [family service guide](family/README.md) describes existing deployment options. Planning documents describe work still to prove.

## Current intake scope

**Owner decision • Windows desktop only.** Run the application, SQLite, private originals, recognition worker and Ollama on the same PC. Use IPv4 loopback only. The pilot address is `http://127.0.0.1:43810`. Keep the worker endpoint configurable and retain dedicated token authentication, host and port checks, network restrictions and lease validation. Synthetic test accounts and console PINs stay the public default. An optional private `DesktopPilot-v3/local-auth.json` on this PC, kept outside git and ignored in review builds, may send that desktop's email PINs.

**No NAS changes until separately authorized, including after December 18.** Defer Tailscale, LAN or public listeners, NAS and shared-service mail, family invitations, phone networking and deployment to shared services. Leave wedding services and public GitHub Pages behavior untouched. Use synthetic data until the Windows junction fix in #62 is independently verified and private testing is cleared.

Follow [#19](https://github.com/mna42603/haven-creek-kitchen/issues/19) for the live work order. [#38](https://github.com/mna42603/haven-creek-kitchen/issues/38) is the desktop integration handoff. The NAS and Cloudflare instructions are future references. Preserve the required `worker-tests-gate` check and branch protections. Distinguish mock tests from real local integration. Do not merge the desktop snapshot wholesale.

## Coordination

1. Check open issues and PRs. Claim one unclaimed task with a comment naming your role, branch, files and proposed next handoff. If already claimed, coordinate with that worker. Roles in titles are work leads, not bot assignments.
2. Branch from current main as intake/<issue>-<summary>. Keep one issue per PR. Preserve unrelated changes. Agree on shared interfaces in the owning issue before changing them. #21 owns server routing and migrations. Other tracks supply modules and tests.
3. Use synthetic inputs in this public repository, including issues, PRs, fixtures, screenshots, logs and workflow artifacts. Keep private addresses, model prompts containing user data, scans, extracted text, account details and secrets out. Never send source material to external inference services.
4. Record blockers promptly. If a service or device is inaccessible, continue against fixtures and state what remains unverified. Do not change unrelated NAS services. Treat staging, production deployment, family invitations and public publication as separate actions.
5. Request review by someone other than the author. Give the coordinator a PR link and reproducible evidence. Keep issues open until acceptance checks pass. A merge alone does not demonstrate deployment.
6. CI workflow changes (.github/workflows/**) are authored by Casey and reviewed by Wes.

## Checks from repository root

Use Node 24. Run the relevant suites while editing and the full baseline before integration.

```sh
set -e
for suite in ingredients.test.cjs meal-choices.test.cjs recipe-sources.test.cjs family-photos.test.cjs responsive.test.cjs
do
  node "$suite"
done
node planner-audit.cjs > /tmp/kitchen-planner-audit.json
node --test family/test.js
```

Add regression coverage for each change. Keep audit output outside Pages. For UI work check phone portrait, desktop, keyboard and touch display. Distinguish emulation from real hardware. For storage work demonstrate backup, restore and rollback in isolation.

## Handoff comment

- Issue, branch, head SHA, PR and role
- Delivered behavior and affected files or contracts
- Commands, results, test environment and unverified cases
- Data changes, rollback steps and privacy impact
- Blockers, next owner and the exact next test
