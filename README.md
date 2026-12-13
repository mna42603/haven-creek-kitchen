Public static cookbook preview. Only recipes explicitly marked reviewed participate in planning, shopping and printed meal plans. Original scans, private source metadata and private review notes are not exported. Unstructured quantities require manual checks. Pages: main / root.

Family names, recipe attributions, cooking annotations and family stories are intentionally included in the public cookbook and printable recipe pages. Original scans, source file references and internal review records are not exported.

Kitchen amounts display as mixed fractions for US measures, and metric amounts use compact decimals. Approximate displays are marked; numeric totals and pantry subtraction retain precision. Run `node ingredients.test.cjs` for regression checks.

## Family review workflow
Scan or type a recipe → Save to our review list → answer the short questions / edit recipe → Save my work → Done. Ready to send → export review file and send privately to owner → owner reconciles changes in private canonical archive → republish approved recipe and update review queue. Every edit records before/after, name and time. Browser history is local, names are self-entered, and there is no shared authentication or automatic publishing. Scanned text and family source are retained in the intake event; original image files must be kept separately. The owner must confirm uncertain quantities, food safety and publication before release.

Family review questions use Yes/No for known facts. Yes keeps the current wording; No reveals a correction field. Missing facts ask for an answer directly; skipping leaves the question open. Full recipe editing, memories and history are optional expandable panels. Answers remain local until owner reconciliation.


## Planner checks

Run `node meal-choices.test.cjs` and `node ingredients.test.cjs` before publishing.
Run `node planner-audit.cjs > /tmp/planner-checks.jsonl` to see the individual shopping lines requiring manual review. Keep the output outside the public site. Missing or duplicate IDs, invalid review statuses and empty reviewed recipes fail the audit. Manual checks are advisory and include legitimate choices such as seasoning to taste. Review status alone does not certify automatic quantity scaling.
