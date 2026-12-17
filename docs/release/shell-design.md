# Local-first desktop shell changes

The stable shell keeps its current identity and visual tokens. The welcome screen
now explains local capture and editing first, places “Continue locally without AI”
before provider controls, describes capture onset/audio review, and distinguishes
optional clip-tagging permission from Studio AI input. A failed helper status
lookup no longer traps the user before the library. No provider is activated by
these changes.

A keyboard-accessible “Set up your first clip” disclosure explains folder/audio,
replay readiness and playback checks, linking directly to recording settings.
Strict multikill availability and unverified detections remain explicit. Navigation
exposes the current page and moves focus to its heading. The shell has a main
landmark. Settings saves announce progress, success and writable-folder recovery
without trapping a disabled button; either save control places feedback beside
it. Reduced-motion preference disables transitions and animations.

Headless tests exercise the production shell with synthetic IPC, including missing
AI helpers, local continuation, keyboard disclosure, current-page/focus semantics,
failed save/retry, status visibility and reduced motion. The separate library test
uses production disk-backed indexing with 201 synthetic clips. Neither constitutes
NVDA, physical Windows, real-clip usability or a complete approved SixStack visual
redesign. Those acceptance tasks remain in acceptance.md.
