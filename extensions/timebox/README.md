# Timebox

Timebox is a local-first visual daily planner for Chrome. It turns intentions into bounded blocks on a configurable local-day timeline, then keeps the current and next block close in the toolbar popup.

## What it includes

- A full day planner with 15, 30, or 60 minute grids and configurable workday bounds.
- Explicit create, edit, shorten, extend, duplicate, complete, skip, restore, and delete controls. Dragging is not required.
- A strict overlap policy that can reject collisions or deliberately allow and visibly mark them.
- A popup with the current block, absolute-time countdown, next block, free-time gap, and quick Start, Complete, and Skip actions.
- Reusable day templates, copy-yesterday, confirmed day clearing, and optional incomplete-block rollover.
- A compact seven-day overview with planned and completed totals, plus label/tag search and status filtering.
- Versioned JSON export/import, state migration, sanitization, stable IDs, and bounded past-day retention.
- A Manifest V3 service worker that serializes every state mutation, batches simultaneous timeline events, and rebuilds the next-event alarm after restarts and state changes. A separate fixed periodic recheck handles DST or time-zone changes. Notifications can be disabled in settings.
- System, deep-navy, and light themes, plus reduced-motion support.

Timebox has no accounts, analytics, network requests, remote fonts, host permissions, or calendar integration.

## Install locally

1. Run `node extensions/timebox/scripts/generate-icons.mjs` if the PNG assets need to be regenerated.
2. Open `chrome://extensions`.
3. Enable **Developer mode**.
4. Choose **Load unpacked** and select `extensions/timebox`.
5. Pin Timebox. Use the toolbar popup for the live view and **Open full planner** for planning.

All data is stored under `timeboxState` in `chrome.storage.local`.

## Timeline rules

Blocks use a strict `YYYY-MM-DD` local-date identity and integer minutes since local midnight. A block must have a positive duration, fit within one local calendar day, and fit within the configured workday. Adjacent blocks are valid. Overlapping blocks are rejected or accepted according to the saved policy.

Absolute timestamps are derived from the date and minute values whenever countdowns or alarms are needed. They are not persisted, so DST and time-zone changes are recomputed from the current browser environment. Local times that do not exist, occur twice, or make a block cross a daylight-saving transition are rejected instead of being normalized silently.

Planner, popup, import, rollover, and settings changes are commands sent to one serialized service-worker queue. UI pages never write full state snapshots, so concurrent surfaces cannot erase one another's unrelated changes.

All reminder/start/end events at the earliest timestamp share one tokenized alarm schedule and are processed together. Before notifying, Timebox matches the alarm token and scheduled time, revalidates each event against the current block status and wall time, and suppresses deliveries delayed by more than two minutes.

Templates contain only reusable block definitions. Applying a template always creates fresh dated block IDs and never links later edits back to the template.

## Validate

```sh
node --test extensions/timebox/tests/*.test.js
find extensions/timebox -type f \( -name '*.js' -o -name '*.mjs' \) -print0 |
  xargs -0 -n1 node --check
node extensions/timebox/scripts/generate-icons.mjs
```

The tests cover local-date and midnight validation, workday bounds, overlap policies, current/next selection, templates, copying, rollover, retention, next alarm events, migration/import sanitization, manifest resources, and icon dimensions.

## Permissions

| Permission | Purpose |
| --- | --- |
| `storage` | Persist local planner state and the currently scheduled event. |
| `alarms` | Wake the service worker for reminders, block starts/ends, rollover, and time-zone rechecks. |
| `notifications` | Show optional Chrome notifications when enabled in Timebox settings. |

## Current scope

Version 1 intentionally does not sync between browsers, connect to calendars, create cross-midnight blocks, or provide a full calendar. Browser notification appearance and timing remain subject to Chrome and operating-system notification settings.
