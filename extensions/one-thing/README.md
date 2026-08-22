# One Thing

One Thing is a dependency-free Manifest V3 extension that replaces the new tab page with exactly one meaningful priority.

## What it does

- Keeps the primary surface to one of three states: blank, active, or completed.
- Adds an optional reason, a today/no-deadline choice, and an intentional replacement flow.
- Gives a completed priority a short undo window before it settles into local history.
- Asks before carrying an unfinished daily priority into a new local day, unless an automatic policy was explicitly selected.
- Runs focus and break timers from absolute timestamps, backed by `chrome.alarms`, so closing a new tab does not reset or drift the timer.
- Offers optional, text-only quick links with validated `http` or `https` URLs.
- Keeps searchable, bounded completion and replacement history in the settings page.
- Exports and imports a sanitized JSON backup.

Everything stays in `chrome.storage.local`. There are no accounts, analytics, network requests, remote fonts, sync storage, streaks, feeds, or gamification.

## Install locally

1. Generate the icons if needed:

   ```sh
   node extensions/one-thing/scripts/generate-icons.mjs
   ```

2. Open `chrome://extensions` in a Chromium browser.
3. Enable **Developer mode**.
4. Choose **Load unpacked** and select `extensions/one-thing`.
5. Open a new tab.

Use the settings button on the new tab, or the extension's **Details → Extension options**, to manage appearance, timer defaults, rollover behavior, quick links, history, and backups.

## Development

Run from the repository root:

```sh
node --test extensions/one-thing/tests/*.test.js
node --check extensions/one-thing/background.js
node --check extensions/one-thing/newtab.js
node --check extensions/one-thing/options.js
node --check extensions/one-thing/lib/actions.js
node --check extensions/one-thing/lib/core.js
node --check extensions/one-thing/lib/storage.js
node --check extensions/one-thing/scripts/generate-icons.mjs
```

There is no build step or runtime dependency.

## Timer completion

One Thing deliberately does not request notification permission. A completed timer is persisted by the background alarm and appears as finished when the next tab opens. If timer sound is enabled and a One Thing tab is open at the finish time, that page plays a short local chime. Browsers may require a prior interaction before allowing audio.
