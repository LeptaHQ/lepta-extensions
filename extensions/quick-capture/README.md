# Quick Capture

Quick Capture is a dependency-free Chrome Manifest V3 extension for catching
notes, selected text, links, and pages in a private local-first inbox.

## What it does

- Opens a keyboard-first popup with a multiline note field and optional tags.
- Captures the current page, selected text, or a focused link in one click.
- Adds context menus for selections, links, pages, and the inbox.
- Searches text, titles, URLs, and tags; filters by type and status; and sorts
  by creation time, update time, or title.
- Supports editing, pinning, archiving, deleting, copying, opening sources,
  confirmed bulk actions, and strong empty states.
- Exports and imports a versioned, sanitized JSON backup.
- Keeps badge counts, retention, quota warnings, and durable errors in sync.
- Optionally accepts `capture your note` in the address bar. Use
  `capture inbox` to open the inbox.

No account, sync, analytics, network request, remote font, or external API is
used. Chrome local extension storage is the only persistence layer.

## Install locally

1. Open `chrome://extensions`.
2. Enable **Developer mode**.
3. Choose **Load unpacked**.
4. Select the `extensions/quick-capture` directory.

The inbox opens after first installation. Pin the toolbar action for the
fastest capture flow.

## Capture flows

### Popup

The note field receives focus immediately. Tab and selection data loads in the
background without disabling typing. Eligible same-origin frames are probed,
then one active selection or focused link is chosen deterministically. Repeated
save shortcuts share a single in-flight request, and edits made while saving
are preserved as the next draft.

- `Ctrl`/`Cmd` + `Enter`: save the note.
- `Alt` + `P`: capture the current page when available.
- `Alt` + `S`: capture the current selection when available.
- `Alt` + `L`: capture the currently focused or selected link when available.

The post-capture setting can keep the popup open, close it, or open the inbox.

### Context menu

Right-click to capture a selection, link, or page, or to open the inbox.
Context captures save source metadata. A short persisted fingerprint window
prevents the same context-menu event from creating multiple items during
rapid clicks or a service-worker restart. Different content or source context
is never intentionally deduplicated.

### Global commands

- `Alt` + `Shift` + `I`: open the inbox.
- `Alt` + `Shift` + `P`: capture the active page.

Chrome may reserve a shortcut. Change assignments at
`chrome://extensions/shortcuts`.

## Data model and storage

Every capture has a stable ID, type (`note`, `selection`, `link`, or `page`),
text, optional title and safe HTTP(S) URL, normalized tags, created and updated
timestamps, pin/archive state, and short source context when relevant. Whole
page HTML and screenshots are never stored.

Stored state is versioned and sanitized on read and write. Unsafe URL schemes,
credential-bearing URLs, malformed imports, oversized fields, duplicate IDs,
and unknown settings are rejected or removed conservatively.

Chrome local storage is normally limited to 10 MB. The inbox shows live usage,
warns at 75%, becomes critical at 85%, and stops growth at 92% so enough space
remains for a durable error record and cleanup. Existing captures can still be
edited, archived, exported, or deleted near the limit.

Auto-archive is off by default. When enabled, old unpinned captures move to the
archive during browser startup, capture activity, settings updates, and one
daily alarm. Worker restarts reuse the existing alarm instead of rescheduling
it. Nothing is deleted automatically.

## JSON backups

Exports use this envelope:

```json
{
  "format": "quick-capture",
  "version": 1,
  "exportedAt": "2026-01-01T00:00:00.000Z",
  "data": {
    "items": [],
    "settings": {}
  }
}
```

Imports can merge or replace. Every imported item and setting passes through
the same sanitizer as local storage. Malformed or over-limit records are
reported and skipped. Replace requires confirmation.

## Permissions

| Permission | Purpose |
| --- | --- |
| `activeTab` | Read the current page title, URL, selection, and focused link after a user gesture. |
| `scripting` | Read only the current selection and focused link for the popup. |
| `contextMenus` | Provide the four right-click capture actions. |
| `storage` | Keep the versioned local inbox and settings. |
| `tabs` | Read the active tab for the page shortcut and open safe sources. |
| `alarms` | Apply optional auto-archive retention each day. |

There are no host permissions.

## Development

Generate the PNG icon set:

```sh
node extensions/quick-capture/scripts/generate-icons.mjs
```

Run the focused tests:

```sh
node --test extensions/quick-capture/tests/*.test.js
```

Check JavaScript syntax:

```sh
find extensions/quick-capture -name '*.js' -type f -print0 \
  | xargs -0 -n1 node --check
```

Run the unpacked Chrome smoke probe with Chrome for Testing or Chromium:

```sh
CHROME_BIN="/path/to/Google Chrome for Testing" \
  node extensions/quick-capture/scripts/smoke-chrome.mjs
```

The probe copies the extension to a temporary directory, adds a localhost-only
host permission to that disposable copy, and verifies the real background
worker, action popup, production all-frame context module, local storage, one
daily alarm, and same-origin iframe selection/link capture through the Chrome
DevTools Protocol.

The icon generator uses only Node built-ins and writes RGBA PNG files at 16,
32, 48, and 128 pixels.

## Practical limits

- Popup selection context is best effort on browser-restricted pages.
- A popup can identify a link only when it is focused or contains the current
  selection; the link context-menu action works anywhere Chrome exposes it.
- Data is device-local. Use JSON export for backup or transfer.
- Chrome may suspend the background service worker between events; persisted
  state and dedupe receipts are designed for that lifecycle.
