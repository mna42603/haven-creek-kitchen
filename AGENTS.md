# Farm Kitchen contributor instructions

For the intake pilot, start at [tracker #19](https://github.com/mna42603/haven-creek-kitchen/issues/19) and read [the pilot plan](docs/recipe-intake.md). For other tasks, apply the relevant repository checks below. The [family service guide](family/README.md) describes existing deployment options. Planning documents describe work still to prove.

## Coordination

1. Check open issues and PRs. Claim one unclaimed task with a comment naming your role, branch, files and proposed next handoff. If already claimed, coordinate with that worker. Roles in titles are work leads, not bot assignments.
2. Branch from current main as intake/<issue>-<summary>. Keep one issue per PR. Preserve unrelated changes. Agree on shared interfaces in the owning issue before changing them. #21 owns server routing and migrations. Other tracks supply modules and tests.
3. Use synthetic inputs in this public repository, including issues, PRs, fixtures, screenshots, logs and workflow artifacts. Keep private addresses, model prompts containing user data, scans, extracted text, account details and secrets out. Never send source material to external inference services.
4. Record blockers promptly. If a service or device is inaccessible, continue against fixtures and state what remains unverified. Do not change unrelated NAS services. Treat staging, production deployment, family invitations and public publication as separate actions.
5. Request review by someone other than the author. Give the coordinator a PR link and reproducible evidence. Keep issues open until acceptance checks pass. A merge alone does not demonstrate deployment.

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
