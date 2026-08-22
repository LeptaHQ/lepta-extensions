# Tab Garden

Tab Garden is a dependency-free Chrome Manifest V3 extension for saving, archiving, snoozing, grouping, and restoring tab sessions without sending browsing data anywhere.

## Features

- Saves the current window as a named local session.
- Archives a window only after the session is safely persisted, closes eligible non-pinned tabs, and always keeps the active safety tab open.
- Groups valid unpinned tabs by normalized domain with native Chrome tab groups.
- Snoozes the current tab for 15 minutes, one hour, tomorrow morning, or next week.
- Reopens due tabs from a restart-safe alarm and retains failed snoozes for automatic retry.
- Restores a whole session or one tab into the current window or a new window.
- Deduplicates restore targets without collapsing URLs that differ by path, query, or fragment.
- Preserves tab titles, URLs, pin state, group labels, and required timestamps only.
- Searches saved names, titles, URLs, and group labels from the full dashboard.
- Caps local archives, snoozes, per-session tabs, total retained tabs, activity history, and serialized state size to stay below Chrome’s storage quota; the oldest sessions are pruned first.

## Install locally

1. Run `node extensions/tab-garden/scripts/generate-icons.mjs` if the PNG icons are missing.
2. Open `chrome://extensions` in Chrome, Edge, Brave, Arc, or another Chromium browser.
3. Enable **Developer mode**.
4. Choose **Load unpacked** and select `extensions/tab-garden`.
5. Pin **Tab Garden** to the toolbar.

Chrome shows a separate **Allow access to file URLs** switch because Tab Garden can save and restore `file://` tabs. Turn it on only if you want that support. Regular `http://` and `https://` tabs do not need host access.

## Behavior and safety

- `http://`, `https://`, and `file://` URLs are restorable.
- Browser pages such as `chrome://settings` and extension pages are explicitly excluded and never closed by archive.
- Pinned tabs are included only when enabled in the dashboard and are never closed by archive.
- Restores into the current window skip URLs already open there. Repeated URLs inside a saved session are restored once.
- Grouping skips pinned and restricted tabs. A failure in one domain does not stop valid domains.
- If a due snooze cannot reopen, its record remains visible with the browser error and an automatic retry time.

## Privacy

All state uses `chrome.storage.local`. Tab Garden has no content scripts, network calls, remote favicons, accounts, analytics, or telemetry. It does not save page content. The `tabs` permission is used to read tab titles, URLs, pin state, and window membership; `tabGroups` labels and groups tabs; `alarms` wakes snoozes; `storage` persists the local model.

## Development

Run from the repository root:

```sh
node --test extensions/tab-garden/tests/*.test.js
find extensions/tab-garden -name '*.js' -print0 | xargs -0 -n1 node --check
node -e "JSON.parse(require('node:fs').readFileSync('extensions/tab-garden/manifest.json'))"
node extensions/tab-garden/scripts/generate-icons.mjs
```

There is no build step or runtime dependency. Reload the unpacked extension from `chrome://extensions` after changing files.

## Current limitations

- Chrome does not allow extensions to archive or snooze browser-internal and other extension pages.
- A restored tab group keeps its saved label but uses Tab Garden’s calm color rotation rather than the original group color.
- File tabs require Chrome’s per-extension **Allow access to file URLs** setting.
