# Local match references

In Library, open a clip’s More actions → Add match reference. Assign the same
reference to clips you believe belong together. Select that reference in the Library
filter to browse them across all pages. References are case-sensitive, editable,
searchable and removable. Empty input removes only that clip’s personal reference.
No sign-in or upload is required.

## Data contract and provenance

Optional additive version-1 sidecar field:

```json
{"localMatch":{"reference":"Friday match 3","source":"user","assignedAt":1797548400000}}
```

`reference` is trimmed, nonempty, at most 120 UTF-16 code units and contains no
ASCII control characters. `assignedAt` is the local assignment timestamp in epoch
milliseconds, not the match time. `source` can only be `user`. The main process
creates both provenance fields; the renderer sends only text. This is a personal
grouping hint, not an official ID, a verified match or evidence that anyone appears
in the clip. It is never used to calculate scores or public player associations.

The existing raw `match.matchId` remains unchanged and is labeled unverified in the
editor if present. It is not merged into the reference facet. Exact reference
filtering keeps `Friday` and `friday` separate; general text search remains forgiving.
Future provider IDs must be namespaced and carry actual evidence. Probabilistic
matches need their own evidence/status model; this field cannot assert them.

## Production path

Renderer editor → preload `setLocalMatch(videoFile, reference)` → main-process
`clip:setLocalMatch` → `setLocalMatchReference` → existing atomic sidecar writer.
The main process validates Library containment, input, version and exact sidecar
video identity. It edits only `localMatch`, preserving captured context, events,
scores, AI fields, ratings and media. Missing/mismatched metadata errors surface
as a retryable save error. Existing filesystem permissions are still authoritative.

`Library` parses valid references, includes them in free-text search and facets,
and applies `localMatchReference` as an exact filter before paging/summary. Invalid
optional provenance is omitted in memory without hiding or rewriting the clip.
No migration runs, and unrelated legacy sidecars are not rewritten.

The modal has labeled help and live save feedback. Save disables controls and
Escape until the write settles; failures retain the entry. After success, facets
and query refresh, with focus on the match filter. Removing the last reference
removes its option and restores the ordinary Library results. Dialog size/text
wrapping supports narrow windows and long references. No placeholder Matches or
Clips You're In destination is added.

## Validation and limits

- `test/local-match.test.ts`: real disposable sidecars/media; assign/reopen/replace/
  remove, score/evidence preservation, invalid paths/values/provenance, pagination,
  exact-case separation and raw-ID isolation.
- `scripts/test-library-paging.py`: production renderer + production filesystem
  Library and assignment function across an IPC seam. Tests save/retry/busy/Escape,
  escaped HTML-like references, two-clip filter, reload and removal; existing
  201-clip pagination/playback/stale-response tests retained. No external requests.
- Typecheck/build and existing suite remain required. Synthetic fixtures validate
  application behavior, not real game identity correctness or Windows user acceptance.

This slice deliberately does not infer matches from timestamps/maps/names, import
rosters, resolve player identities, find public clips, or send notifications. Those
require independent source, consent and presence evidence. Single-clip assignment
is implemented; batch assignment and reference suggestions remain future work.
