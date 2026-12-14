# Reviewed ingredient contract • issue 24

Run `node --test docs/recipe-contracts/eligibility.test.cjs` from the repository root. This is an executable reference for #25 and #26. It does not change the live planner or approve catalog records.

## Boundary with capture and review

Keep #21 job results unchanged. Store a reference to capture version, ordered hashes, page ID, original-coordinate box and evidence index. Retain raw source and engine metadata including uncertainty, strike-through, abstention and alternatives. Never fill missing evidence with an inferred number. An identified reviewer must resolve disputed tokens against the original, preserving both readings. Manual entry is allowed. A high confidence score alone cannot resolve a question.

Project the review log server-side into a Map keyed by immutable revision ID. Derive confirmed and resolved from authorized decisions on that exact revision. Never trust these fields from a worker or browser. Changes invalidate prior decisions for affected fields and require new approval. The reference consumes validated projections only. It does not authenticate users or detect a confidently wrong value such as 112 without evidence or review flags.

| Input | Meaning |
|---|---|
| approved, published | Exact approved and family-published revision IDs. Kitchen testing and public release are separate. |
| openEssential | Count outstanding required questions including yield, missing pages, steps, contradictory times or temperatures, uncertain ingredients and component conversions. Missing count fails closed. |
| lines | Ordered leaf or component records. Keep the source group such as filling or crust. Use a stable key per logical ingredient occurrence across overlapping scans. |
| raw, evidence | Original wording and optional #21 evidence. Preserve corrections and provenance separately. |
| exact | Confirmed canonical name, positive string quantity and explicit unit. Preserve unit case. Never automatically equate T and t or convert volume to mass. |
| manual | Explicit reviewer decision to check an amount manually. Show it as a checklist item without an automatic total. Never classify an unresolved ambiguity as manual just to pass. |
| component | A pinned revision ref and exact batches string based on confirmed component yield. Use a prepared ingredient OR a component, never both. Missing or repeated references require reconciliation. |

Resolve one choice per formula before projection. Preserve both range endpoints in the source record. Require a chosen planning amount or a confirmed manual check. Keep package counts and size separately until validated. Flag duplicate pages before issuing occurrence keys. Combine deliberate repeated component uses into a verified batch conversion, retaining all evidence. Distinct occurrences of the same ingredient may have different keys.

## Planner handoff

Call `evaluate(rootId, catalog, batches, includeOptional)` for a single planned revision. A blocked result must display checks and contribute no totals. An eligible result can contain manual items. Surface every manual item. Pass the returned lines as ingredients to KitchenTotals.analyze with batches set to 1 because the projection already scaled them. Preserve existing pantry behavior and do not reuse stock keys after a dimension change. The fixture keeps rational arithmetic through scaling. The existing calculator uses numeric totals.

Keep the #6 catalog reconciliation separate. The fixtures are synthetic and do not certify the historical ingredient rows. #25 owns the decision adapter and #26 owns the planner wiring. Request review on those boundaries before enabling the gate.
