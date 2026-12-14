# Local acceptance benchmark • issue 27

**Status — no real acceptance run yet.** This tool checks a manually aligned set of quantity observations and restored file hashes. It does not read photos, evaluate privacy, or authorize a release. No dependency on the #24 branch.

## Freeze reference data before tuning

Use consenting private examples outside the Git checkout. Freeze a manifest with opaque case IDs, original SHA-256 hashes in source order, reference transcriptions, region IDs, page grouping, expected components, required questions and correction history. A second person checks the reference independently. Record a manifest digest privately. Keep training and tuning cases separate. Run the known failed countertop photo as an additional regression outside the blind score. Do not count a manually transcribed text import as an OCR success.

| IDs | group | Challenge |
|---|---|---|
| 01–05 | print | Clean fractions, small units, temperatures, tables and mixed fractions |
| 06–10 | book | Curvature, glare, shadows, angled shots and multiple columns |
| 11–15 | block | Hand printing, overwritten amounts, faded pencil and marginal notes |
| 16–20 | cursive | Joined letters, unusual abbreviations, cross-outs and uncertain numbers |
| 21–25 | card | Small cards, both sides, orientation, page order and missing backs |
| 26–30 | multipage | Overlap, ingredient groups, separate seasoning, missing pages and scanned PDF |

Include five different recipes per group. Tag each region independently as print, hand (block) or cursive. Never count one source in two cases. Measure all legible expected ingredient amounts before correction. Include package size and explicit ranges. For genuinely illegible regions record an expected question separately. Score unsupported guesses there as extra predictions. Report times, temperatures and yields separately from ingredient accuracy.

## Private input format

One reference array element and its matching observation are illustrated below. The abbreviated examples require replacement hashes. Use one pair of files per engine/version. No file paths or private text in public results.

```json
[{"id":"01","group":"print","hashes":["<64 lowercase hex>"],"fields":[{"id":"p1-r1","style":"print","amount":"1/2","unit":"cup"}]}]
```

```json
[{"id":"01","restored":["<rehash of restored bytes>"],"fields":[{"id":"p1-r1","amount":"1/2","unit":"cup","uncertain":false}]}]
```

Align predictions to reference IDs by source location before inspecting correctness. Preserve original-coordinate boxes from #21 and #23 in a private audit log. Assign unmatched predictions distinct extra IDs. An explicit abstention has only id and abstain set to true. Missing pages leave their expected fields unmatched. Compare exact strings after identical deterministic formatting on both sides (for example ½ to 1/2, plural units to singular, range endpoints joined with two dots). Never repair OCR, select a favorable alternative, round, infer units or substitute the reference for the observed text. Store flags separately. Hash actual restored source bytes independently, not manifest copies. A count mismatch fails the case's restore check.

```sh
node --test docs/recipe-benchmark/score.test.cjs
node docs/recipe-benchmark/score.cjs /private/reference.json /private/observations.json
```

Exit 2 means malformed input, 1 means hold, 0 means manual review still required. Report raw counts. Missing, wrong and abstained values all count against the denominator. Require 99% print and 95% combined handwriting without rounding up. Report cursive separately. Unflagged substitutions, extra predictions, incomplete coverage or incomplete restore block progression. Investigate every extra field privately.

## Manual release record for #19

- [ ] Record dataset version, pipeline, app revision, device and model versions, scan latency, review time and correction count. Mark unsupported configurations untested.
- [ ] Record exact grouping, missing pages, cross-outs, component links, times, temperatures, yield errors and silent inventions. Reject any silent invention. Compare the known noisy regression with its separately verified transcription.
- [ ] Verify every original after restore. Confirm zero unauthorized reads/writes, including after member removal and expired reviewer grants.
- [ ] Verify phone capture, desktop and touch display, interrupted upload, desktop offline, stale job response, reviewer conflict and independent shopping plans on the integrated build.
- [ ] Publish aggregate results and synthetic reproductions only. Give separate decisions for manual capture and recognition. Require independent review and project-owner acceptance before rollout.
