# Recipe scan artwork for Wes

[Issue #153](https://github.com/mna42603/haven-creek-kitchen/issues/153) extends [#141](https://github.com/mna42603/haven-creek-kitchen/issues/141) and the [cookbook tracker in PR #152](https://github.com/mna42603/haven-creek-kitchen/pull/152).

Keep the handwritten original on the left and the draft on the right. Use the brass lens to compare a specific amount with its source. Keep the review action and status text outside the artwork so they remain readable on a phone.

![Four illustrated states for the recipe scanner](Artwork-guide.webp)

## Take only the layers you need

The **art** directory is the reusable set. It has no recipe text. The background is a generated blank version of the approved illustration. The overlays and icons are SVG files. **paint-book.js** is an optional drawing example. It has no scan timers, job polling, approval logic or application state.

| File | Intended use |
| --- | --- |
| cookbook-768.webp and cookbook-1536.webp | 3∶2 book, 768 × 512 or 1536 × 1024 pixels. Pick one resolution based on rendered width and pixel density. |
| source-card.svg and ink-strokes.svg | Separate taped card and abstract handwriting for a missing preview. Leave off the strokes while uploading. |
| draft-rules.svg | Decorative page divider and lines while actual draft text is unavailable. |
| brass-lens.svg | Brass ring and wood handle with a transparent, lightly glazed lens. Draw the enlarged source underneath. |
| flag-line.svg and review-frame.svg | Highlight an identified draft row and surround the review label. Draw the label in the app's language. |
| bookmark.svg | Rust bookmark marking a saved place. |
| icon-*.svg | Upload, queue, read, check, review, complete, hold and attention. Use all controls and accessible text in the DOM. |

## Placement

Use a 1536 × 1024 drawing surface with the spine at x = 768. Fit the full spread without cropping. The left page holds a preview within x = 216–710 and y = 198–760, centered and scaled to fit. The draft occupies x = 821–1320. Place the title at y = 267, ingredient baselines at 364 + 67 × row, and the review stamp near (1067, 754).

The lens is 355 × 380 units with its optical center at (126, 126) relative to its top left. Clip the enlarged preview to a radius of 101 and paint the lens over it. The example uses 2.25× magnification and keeps the handle clear of the right page. The focus point is normalized to the same upright preview being shown, after any crop and rotation. A count alone cannot locate a line.

## Hook into the existing tracker

1. Copy selected artwork to a locally served directory such as `assets/scan/`. Keep the existing family server asset restrictions. Bundle the optional renderer with the existing scan script if you use it.
2. At the existing scene mount, retain a single 3∶2 canvas per tracker. Set `aria-hidden="true"` and use the adjacent status text, keyboard actions and batch controls from #152. Preserve the existing SVG as a load-error fallback. Keep the home screen neutral if it lacks an authorized preview.
3. Load artwork once. Call paint with the latest capture version after the assets load. Reuse the image objects on subsequent updates and discard stale results when switching recipes.

```js
// Run once for this illustration size. Copy art/ to assets/scan/ first.
const art = await CookbookArt.preload('assets/scan/', canvas.width)

// Call on a meaningful update with current, authorized data only.
CookbookArt.paint(canvas, art, {
  mode: view.mode,
  preview: uprightLocalPage,
  title: draftTitle,
  lines: draftIngredientLines,
  flagIndex: matchingRowIndex,
  point: verifiedPointOnThisPage,
  stamp: 'FOR REVIEW'
})
```

The mode names match the reference adapter in the demo ZIP. Use reading for reading_pages, zoom for zoom_checking, and ready for a reviewable result. The other modes are upload, uploadFailed, saved, queued, offline, structuring, verifying, unknown and manual. Pass a decoded local image or canvas for preview. Omit any unavailable optional fields. Pass a zero-based flagIndex only for a known matching ingredient. Set point to an object with x and y between 0 and 1 only when evidence identifies that location in the current preview.

4. Preserve the original full ingredient text and exact values in the accessible review UI. The art shows up to five shortened lines. Offer confirm, free correction or deferral in the existing draft. Never silently select one of the demo choices. Clear canvas and release preview resources on logout or capture change.
5. Keep the five-step progress indicator compact at phone width. Gate leave-page advice on confirmed saving. Stop decorative motion in offline, error and reduced-motion states. Never derive completion from a percentage or an elapsed duration.

## Preview files

These synthetic examples stay out of the app bundle.

- [21-second motion study](reference/Haven-Creek-Scan.mp4)
- [Offline interactive demo](reference/Haven-Creek-Scan-Preview.html) • Download the raw file and open it locally. Try **Stages → Ready for review → Review recipe**.
- [Original demo source, adapter, tests and font licenses](reference/Haven-Creek-Scan-Handoff.zip) • Its book.webp has sample handwriting baked in. Use the blank backgrounds in art/ for the actual screen.

The reference demo passed 28 simulated tests. The new layers were checked in a separate canvas render with all 15 SVGs, 12 fallback states, valid and invalid lens points, and clearing on a capture switch. The sample uses a generated recipe card. Still verify the integrated browser layout, touch, reduced motion, the actual worker and evidence availability. This design package changes no running site or service.
