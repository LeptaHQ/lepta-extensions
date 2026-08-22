# Page Notes

Page Notes is a dependency-free Chrome Manifest V3 extension for private notes and careful text highlights attached to the pages and sites where they matter.

## Features

- Writes and autosaves notes from the toolbar popup.
- Scopes a note to one canonical page or one exact normalized hostname.
- Pins, categorizes, colors, edits, and deletes notes.
- Saves selected page text from the context menu or popup.
- Reapplies highlights with conservative text-quote anchors.
- Marks changed or ambiguous highlights unresolved instead of guessing.
- Optionally shows a small in-page count marker.
- Searches note text, selected text, page titles, URLs, hostnames, and tags.
- Filters by page/site scope, pinned status, and unresolved highlights.
- Imports, exports, and clears the local notebook.
- Shows current storage usage and a visible safety limit.

## Privacy and data model

Page Notes has no account, network requests, remote fonts, analytics, sync, or page-content uploads. All state is stored under `pageNotesState` in `chrome.storage.local`.

The versioned model stores at most 300 entries and stops writes above a 4 MB safety limit. Individual notes are limited to 8,000 characters and highlights to 2,000 characters. URLs, titles, tags, categories, IDs, and timestamps are sanitized before persistence.

A highlight stores only:

- The exact selected text.
- Up to 64 characters immediately before and after the selection.
- The selection's occurrence index and total occurrence count.
- Its source URL, title, hostname, presentation metadata, and timestamps.

Page Notes never persists the full text or HTML of a page.

## Page identity

Page identity is intentionally conservative:

- Fragments are stripped.
- Hostname case and default ports are normalized by the URL parser.
- Credentials are removed.
- Query parameters, their values, and their order are preserved.
- Different query strings remain different pages.
- Site notes match one normalized hostname exactly; there is no suffix matching.

## Highlight anchoring

The content script indexes readable text nodes while excluding scripts, styles, form controls, editable regions, code, preformatted text, SVG, MathML, templates, and extension-owned UI.

Reapplication first requires exact selected text. Repeated text requires unique matching context. Occurrence metadata is only used when the number of occurrences is unchanged and there is contextual evidence. If the page changed or more than one candidate remains, the highlight is marked unresolved.

Highlights use the browser's CSS Custom Highlight API, so Page Notes does not wrap or rewrite page DOM. The content script is declared only for `http://*/*` and `https://*/*`, including frames so context-menu selections are handled at their source. It stays passive when a document has no entries and the optional marker is not needed. Chrome 105 or newer is required.

## Install locally

1. Run the icon generator if needed:

   ```sh
   node extensions/page-notes/scripts/generate-icons.mjs
   ```

2. Open `chrome://extensions`.
3. Enable **Developer mode**.
4. Choose **Load unpacked** and select `extensions/page-notes`.
5. Pin **Page Notes** to the toolbar.

After reloading an unpacked extension, refresh already-open web pages once so the content script can attach.

## Development

Run from the repository root:

```sh
node --test extensions/page-notes/tests/*.test.js
find extensions/page-notes -type f \( -name '*.js' -o -name '*.mjs' \) -print0 | xargs -0 -n1 node --check
node extensions/page-notes/scripts/generate-icons.mjs
```

There is no build step and there are no runtime dependencies.

## Browser checks

Before publishing, load the unpacked extension and verify:

1. Popup note autosave, scope, pin, metadata, edit, delete, and restricted-page messaging.
2. Context-menu and popup highlighting on unique and repeated article text.
3. Resolved and unresolved states after changing page content.
4. Marker enable/disable behavior.
5. Notebook search, filters, sort, detail edits, and source links.
6. Export, merge import, oversized/invalid import errors, and clear confirmation.
7. Keyboard focus, `/` search shortcut, reduced motion, and narrow-window layout.
