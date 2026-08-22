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

Page Notes has no account, network requests, remote fonts, analytics, sync, or page-content uploads. Durable notebook state is stored under `pageNotesState` in `chrome.storage.local`.

The versioned model stores at most 300 entries and stops writes above a 4 MB safety limit. Individual notes are limited to 8,000 characters and highlights to 2,000 characters. URLs, titles, tags, categories, IDs, and timestamps are sanitized before persistence.

A highlight stores only:

- The exact selected text.
- Up to 64 characters immediately before and after the selection.
- The selection's occurrence index and total occurrence count.
- Its source URL, title, hostname, presentation metadata, and timestamps.

Page Notes never persists the full text or HTML of a page.

Resolved and unresolved outcomes are document observations, not durable note
data. They are kept in `chrome.storage.session` per tab, frame, and document,
expire after 30 minutes, disappear when Chrome exits, and never write back to
`chrome.storage.local`. Different documents showing the same URL therefore
cannot alternate a shared stored status. Timestamped empty observations keep
late reports from superseded documents from winning, and the session data is
byte-bounded below Chrome 105's 1 MB quota. Active documents revalidate before
the TTL and clear/re-report their observations across page lifecycle changes.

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

Matched `Range` objects stay only in the extension's isolated content-script
world. Their visible rectangles are drawn in an extension-owned closed Shadow
DOM overlay that follows scroll, resize, and relevant page mutations. Page
Notes does not use the document-wide `CSS.highlights` registry, wrap or rewrite
page text, or place selected text and entry IDs in host-visible attributes.

The content script is declared only for `http://*/*` and `https://*/*`,
including frames so context-menu selections are handled at their source. The
matching host permissions and `scripting` permission let the service worker
attach it on demand when an already-open tab missed injection after install or
reload. A failed attachment is surfaced with a red `!` toolbar badge and an
explanatory action title. The script stays passive when a document has no
entries and the optional marker is not needed. Chrome 105 or newer is required.

The 1.0.1 upgrade reloads open HTTP and HTTPS tabs once. This retires invalidated
1.0.0 content-script observers that could otherwise recreate the old
document-wide CSS Highlight registry after cleanup. Before reloading, Page
Notes installs an isolated cleanup guard. If a page cancels replacement, the
guard remains active and the toolbar shows a refresh warning until V4 attaches.

## Install locally

1. Run the icon generator if needed:

   ```sh
   node extensions/page-notes/scripts/generate-icons.mjs
   ```

2. Open `chrome://extensions`.
3. Enable **Developer mode**.
4. Choose **Load unpacked** and select `extensions/page-notes`.
5. Pin **Page Notes** to the toolbar.

After reloading an unpacked extension, a highlight action can attach Page Notes
to an already-open web page automatically. Refresh the page if you want
previously saved highlights to render before taking any action.

## Development

Run from the repository root:

```sh
node --test extensions/page-notes/tests/*.test.js
find extensions/page-notes -type f \( -name '*.js' -o -name '*.mjs' \) -print0 | xargs -0 -n1 node --check
node extensions/page-notes/scripts/generate-icons.mjs
PAGE_NOTES_CHROME="/path/to/Chrome for Testing" node extensions/page-notes/tests/browser-smoke.mjs
```

The browser smoke test loads the unpacked extension in a temporary Chrome
profile. It verifies isolated highlight rendering and host-world privacy,
legacy registry cleanup, layout remeasurement, report recovery after a service
worker restart, on-demand attachment to a page opened while the extension is
disabled, and SPA identity transitions. There is no build step and there are no
runtime dependencies.

## Browser checks

Before publishing, load the unpacked extension and verify:

1. Popup note autosave, scope, pin, metadata, edit, delete, and restricted-page messaging.
2. Context-menu and popup highlighting on unique and repeated article text.
3. Resolved and unresolved states after changing page content.
4. Marker enable/disable behavior.
5. Notebook search, filters, sort, detail edits, and source links.
6. Export, merge import, oversized/invalid import errors, and clear confirmation.
7. Keyboard focus, `/` search shortcut, reduced motion, and narrow-window layout.
