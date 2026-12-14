# Media Library Productization Implementation Plan

> **For agentic workers:** Use executing-plans task-by-task. The final UX/safety review ran through the read-only `review-ui-safety` subagent; its second review found no remaining must-fix issues in the requested scope.

**Goal:** Deliver a compact Apple HIG-inspired media utility with safe deletion and genuine macOS file clipboard.

**Architecture:** Keep the existing Host routes, concurrent downloader and module-scoped persistent UI state. Restyle the existing Client rather than replace its state machine. Native clipboard uses argv-based AppleScript with no byte conversion or text fallback.

**Tech Stack:** Plain React Client bundle, Node ESM Host, macOS osascript, existing node regression harness.

## Design / delegated decisions
The user explicitly delegated design and execution. Adopt a restrained media-library aesthetic: compact header/navigation, aligned neutral surfaces, comfortable thumbnails, bounded preview, primary Copy File plus progressively disclosed organizing actions. No faux glass or marketing hero. Preserve download selection, persistent tabs, progress and newest-first grouping. Irreversible file/post deletion requires a modal naming the target and count, default Cancel, Escape cancellation, trapped focus and restored focus. Clipboard preserves original GIF/MP4 bytes; destination apps may reject file paste. Non-macOS reports unsupported, never copies path text or flattens GIFs.

## Constraints
- Use only inspected DSH theme tokens; keep light/dark adaptation.
- No new dependencies, replacement server, credentials or real-library test deletion.
- Existing pending changes belong to this task; no reset.
- No authenticated browser-control tool available: do not claim live visual verification.

## Tasks
- [x] Add failing interaction regressions for file/post delete cancellation/confirmation and native clipboard route.
- [x] Implement accessible confirmation and clipboard feedback; synchronize locale dictionaries.
- [x] Add clipboard runner unit tests, then implement argv-only macOS file pasteboard helper and integrate route.
- [x] Tighten layout hierarchy, toolbar, empty state and responsive library; run existing regression suites.
- [ ] Review diff, update documentation/package, reload exact installed bundle, verify live route/slot, commit and push.

## Review focus
Injection-safe paths; file vs bitmap semantics; no deletion before confirmation; explicit destructive count; keyboard/accessibility; narrow layouts; tab persistence; package includes all runtime dependencies. Verify tests with fresh output before completion. Independent reviewer completed initial and final read-only reviews; final review found no remaining must-fix issues. Record live-UI limits honestly.

## Validation
Run syntax checks, clipboard isolated node tests, existing core/routes/client tests. Existing layout harness is historical geometry evidence only, not verification of the authenticated running UI. Do not start alternate browser or server to compensate for absent browser control.

## Release evidence
- `npm test`: exit 0; 8 isolated clipboard/file-safety tests, 55 core checks, 100 route checks, and 91 Client behavior assertions pass. The final rerun after packaging cleanup also exits 0. Real-network downloads use owned temporary directories. No actual clipboard write or user-library deletion in tests.
- Red-to-green regressions: background boolean inert, library-root deletion rejection, and deleted-file preview selection. Rename preview/copy assertions pass.
- Syntax checks and `git diff --check`: exit 0. Package dry-run verifies all imported runtime files, including previously omitted job worker and new clipboard helper.
- Installed link resolves to this source checkout. Exact `include:dsh-xgif` was disabled/re-enabled, both operations applied. Existing GUI Host `/dsh-xgif/progress` returns HTTP 200, ok=true after reload.
- Client Inspect reports active `main` occupant with key `dsh-xgif`. This proves registration, not rendered layout or loaded revision. Existing GUI shell returns HTTP 401 to unauthenticated fetch; no credential workarounds attempted. User must refresh the existing authenticated page to ensure the new Client bundle is loaded.
- No live visual, DOM-focus or receiving-app clipboard acceptance verification. Legacy synthetic layout harness was not executed and is not release acceptance.
- Removed unused detail-image declarations/assets rather than presenting an obsolete mock preview; localized usage and limitations are in metadata with README fallback.
- Remote verification initially failed with Git HTTP/2 framing error; an explicitly bounded HTTP/1.1 retry is used without changing global configuration.
