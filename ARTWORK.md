# Recipe artwork automation

This is a manual, dry-run-first workflow. No paid API requests run on a push or schedule.
The generator uses the public cookbook recipe JSON, not the private recipe archive.
Existing images are never overwritten. Correct recipe IDs are the authoritative keys.

## Setup
1. Create a dedicated OpenAI API project/key with an appropriate budget and rate limits. Organization verification may be required.
2. In this repository, Settings → Secrets and variables → Actions, create an **OPENAI_API_KEY** repository secret. Do not paste the key into chat, source files or logs.
3. Actions → Recipe artwork → Run workflow on main. Leave apply unchecked first. The report lists candidates, broken assets and orphan mappings. Download the report artifact.
4. Run with apply checked, limit 1, workers 1 to test an end-to-end paid generation and publish.
5. Review the resulting image in the cookbook and print view, then increase limit to 10–20 and workers to 5. Include drafts only when desired. To finish the backlog, repeat until the inventory reports zero missing or only blocked recipes. Do not use repeated retries to bypass a budget or API error.

The exact defaults are GPT Image 2, high quality, 1536×1152, GPT-5 mini vision review, 1448×1086 and 640×480 WebP output, and at most two image requests per selected recipe. Model access and charges depend on the API project. The dry-run reports the maximum number of image requests; vision checks are additional requests. Automated visual review is imperfect: human review of exceptions and a sample of accepted results is recommended. Network/API errors do not trigger blind retries.

A single publishing job commits approved images, correct mappings, and cache versions together; it never force-pushes. Concurrent main-branch edits may cause a safe push failure. No generated image is published on a failed visual review. A report artifact lists failures; rerun after fixing them. Existing images are checked for valid WebP files; an unmapped existing asset or incomplete source is blocked for manual review.

GitHub Pages: a commit created using the default GITHUB_TOKEN may not trigger another workflow or a Pages branch build. Verify deployment manually after the first paid run, or configure the existing Pages workflow to deploy the resulting commit explicitly. This pipeline verifies repository assets, not live browser rendering. The next phase should integrate deployment and a Playwright smoke test, after confirming the actual hosting configuration.

For local inventory: install Pillow and run `python scripts/generate_recipe_artwork.py --include-drafts --limit 123`. No API key needed for inventory. To run a paid batch locally, set OPENAI_API_KEY in the environment and explicitly add --apply. Review and commit changes yourself.
