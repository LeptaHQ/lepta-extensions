# Sini

Sini is a synchronized watch-party extension for YouTube, Netflix, Disney+, Prime Video (including common Amazon domains), Hulu, and Max/HBO Max.

## What it does

- Creates anonymous six-hour rooms with an eight-character code and shareable link.
- Synchronizes play, pause, seek, and playback speed from an authoritative room timeline.
- Pauses correction during buffering and detected ad breaks.
- Includes participant presence, bounded text chat, emoji reactions, and a synchronized countdown.
- Lets the host choose host-only or everyone-controls mode.
- Falls back to everyone-controls while the host is offline and restores the host role with its local capability when it reconnects.

Sini never proxies or rebroadcasts video. Every participant watches through their own account on the original streaming service.

## Local development

Run the Cloudflare Worker and storefront:

```sh
npx wrangler dev --port 8787
```

Load `extensions/sini/` from `chrome://extensions` with Developer mode enabled. For local relay testing, set the development endpoint from the extension service worker console:

```js
chrome.storage.local.set({
  siniProfile: {
    version: 1,
    clientId: crypto.randomUUID(),
    displayName: "Guest",
    activeRoom: null,
    apiOrigin: "http://127.0.0.1:8787"
  }
});
```

The production endpoint is `https://extensions.lepta.app`.

## Release package

From the repository root:

```sh
npm run package:sini
```

Upload `dist/sini-1.0.5.zip` to the Chrome Web Store Developer Dashboard. The storefront also serves `store/downloads/sini.zip` for manual beta installation until the official listing URL is configured.

## Privacy and limits

Room data is sent through the Sini Cloudflare Worker so participants can synchronize across devices. Rooms expire after six hours and empty rooms are removed after ten minutes. Chat is capped at the latest 80 messages. No account, analytics SDK, video content, passwords, or streaming credentials are collected.

Participants must have their own access to the shared streaming title. Ad-supported plans can receive different ads; Sini suspends correction while an ad or buffering state is detected and resynchronizes afterward.
