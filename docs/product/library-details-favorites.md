# Library titles, descriptions and favorites (LIBRARY-02)

In Library, use the heart on a clip card to favorite it, or More actions → Add title
& description. The **Favorites** toggle filters all pages; search also matches titles
and descriptions. Everything stays on the device; no sign-in or upload is involved.

## Data contract

Optional additive version-1 sidecar fields, absent on older clips:

```json
{"userDetails":{"title":"Four-hit clutch","description":"Notes","updatedAt":1797548400000},"favoritedAt":1797548400000}
```

- `title`: trimmed, one line, at most 100 UTF-16 code units, no control characters.
- `description`: trimmed, at most 1000 code units; line breaks normalized to `\n`
  and tabs allowed, other control characters rejected.
- Clearing both title and description removes `userDetails`; unfavoriting removes
  `favoritedAt`. Favoriting twice keeps the first timestamp.
- Manual text is stored separately from captured metadata, AI summaries and scores.
  It never contributes to scores, tags, rules or evidence, and is rendered only as
  escaped text (cards, player title, editor).

## Production path

Renderer → preload `setDetails` / `setFavorite` → main `clip:setDetails` /
`clip:setFavorite` → `src/main/clip-details.ts` → `editSidecar` (shared with local
match references) → existing atomic `writeFileAtomic`.
`editSidecar` validates Library containment and sidecar identity, re-reads the
sidecar synchronously on every call and changes only the requested field, so edits to
different fields, ratings, mic choice, local match references and unknown future fields
cannot overwrite each other with stale data. No rescoring and no media or cover access.

`Library` validates the optional fields on read (invalid values are omitted in
memory without hiding or rewriting the clip), includes title/description in free-text
search, applies `favoritesOnly` before paging and summaries, and reports a `favorites`
facet count.

## UI behavior

Editor dialog with labelled fields and counters, live status, disabled controls and
ignored Escape while saving, retained input plus retry on error, Ctrl/Cmd+Enter to
save, and focus returned to the clip card. Favorite toggle uses `aria-pressed`, shows a
per-card alert on failure and is retried by selecting it again; focus follows the clip
or falls back to the Favorites filter when the clip leaves a filtered view.

## Validation and limits

- `test/clip-details.test.ts`: validation, disk edit/reopen/search/clear, favorite
  idempotence, unknown/legacy fields, evidence and media bytes, old/invalid sidecars,
  rejected input, atomic write failure, interleaved field edits and retry, filter + paging.
- `scripts/test-library-paging.py`: production renderer with real disk writes through
  the same functions. Covers validation error, injected failure and retry, busy/Escape,
  Ctrl+Enter, HTML-like text, 400 px editor, favorite failure/retry/filter/unfavorite
  focus, search composition, reload persistence, unchanged evidence/rating/media hash,
  and unchanged playback, pagination and summary behavior. Zero external requests.
- Not established: Windows/NVDA/real-library usability; batch editing, collections and
  tag editing are not implemented.

## LIBRARY-03 additions

- **Header overlap fix.** At about 900 px the single-row Library header let the tag-chip
  container collapse to a sliver, so chips painted over Sort. Below 1200 px the header now
  wraps and the chips take their own full row (CSS only, `renderer/style.css`).
- **Sort: Favorites first.** New `favorites` sort key in `library.ts`: most recently
  favorited first, then all non-favorites by the existing tie-breaks (score, newest). It is
  applied after search/filters (including Favorites-only, rating) and before paging, through
  the same production query path. "My rating" already existed and is unchanged. An unknown
  sort value from IPC now falls back to Newest instead of throwing.
- **Undo for cleared text: in-dialog "Restore saved text"** (chosen over post-save undo:
  nothing is written until Save, so it needs no second write path, cannot race other sidecar
  edits and cannot leave a half-undone state). The button appears only when the fields differ
  from the text saved when the dialog opened and a saved title/description existed; it resets
  both fields, writes nothing, and Escape/Close after clearing leaves the sidecar byte-identical.
  Once Save succeeds, the previous text is not recoverable (the existing atomic path is unchanged).
- **Tests.** `test/library.test.ts` (favorites sort composition with filter, rating, paging,
  invalid timestamps, unknown sort). `scripts/test-library-paging.py`: favorites-first order and
  composition in the renderer, restore/cancel byte checks, and per-chip no-overlap/no-collapse
  and no-horizontal-scroll checks at 400/900/1280/1600 px (verified to fail on the old CSS).
