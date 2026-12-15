## Family Kitchen development

Start with [the work tracker](https://github.com/mna42603/haven-creek-kitchen/issues/19), [contributor instructions](AGENTS.md) and [the desktop pilot plan](docs/recipe-intake.md). Use [the desktop handoff](https://github.com/mna42603/haven-creek-kitchen/issues/38). NAS deployment is deferred until separately authorized. Pilot features require separate verification.

## Public cookbook

Public static cookbook preview. Only recipes explicitly marked reviewed participate in planning, shopping and printed meal plans. Original scans, private source metadata and private review notes are not exported. Unstructured quantities require manual checks. Pages: main / root.

Family names, recipe attributions, cooking annotations and family stories are intentionally included in the public cookbook and printable recipe pages. Original scans, source file references and internal review records are not exported.

Kitchen amounts display as mixed fractions for US measures, and metric amounts use compact decimals. Approximate displays are marked; numeric totals and pantry subtraction retain precision. Run `node ingredients.test.cjs` for regression checks.

## Family review workflow
Scan or type a recipe → Save to our review list → answer the short questions / edit recipe → Save my work → Done. Ready to send → export review file and send privately to owner → owner reconciles changes in private canonical archive → republish approved recipe and update review queue. Every edit records before/after, name and time. Browser history is local, names are self-entered, and there is no shared authentication or automatic publishing. Scanned text and family source are retained in the intake event; originals are saved separately in this browser’s IndexedDB. Keep independent backups. The owner must confirm uncertain quantities, food safety and publication before release.

Family review questions use Yes/No for known facts. Yes keeps the current wording; No reveals a correction field. Missing facts ask for an answer directly; skipping leaves the question open. Full recipe editing, memories and history are optional expandable panels. Answers remain local until owner reconciliation.


## Planner checks

Run `node meal-choices.test.cjs` and `node ingredients.test.cjs` before publishing.
Run `node planner-audit.cjs > /tmp/planner-checks.jsonl` to see the individual shopping lines requiring manual review. Keep the output outside the public site. Missing or duplicate IDs, invalid review statuses and empty reviewed recipes fail the audit. Manual checks are advisory and include legitimate choices such as seasoning to taste. Review status alone does not certify automatic quantity scaling.


## Local source files

Scan accepts up to eight JPEG, PNG, WebP, PDF, DOCX or TXT files. The bundled rule-based print reader runs locally on photos and can reject unreadable results. Check measurements against the original. Paste selectable PDF text or transcribe manually as needed. Standard DOCX body paragraphs and UTF-8 TXT are appended in selection order. Check tables, headers, text boxes, handwriting and images manually. DOCX requires browser support for raw deflate decompression. Remove file leaves copied text for editing.

Saving creates a pending review and links originals on this browser profile. Other users of the same browser profile can see them. Clearing site data removes local copies. JSON exports omit binary files. Share draft & files includes originals when the browser supports file sharing. Run `node recipe-sources.test.cjs` for source checks. Browser testing should include saving, closing and reopening a draft, opening each original, and checking Word text against the source.
