# Touch Grass

Touch Grass is a dependency-free Manifest V3 browser extension that replaces distracting websites with a deliberate pause and a message you chose.

## Features

- Blocks a domain and all of its subdomains with browser-native dynamic rules.
- Blocks a site for any number of days, then allows it automatically.
- Gives every site its own preset or custom message.
- Adds the current tab in two clicks from the toolbar popup.
- Includes a full site manager with search, edit, enable, and remove controls.
- Can pause all rules for 15 minutes, one hour, or until tomorrow.
- Stores everything locally in the browser.

## Install locally

1. Run `npm run icons` if the PNG icons are missing.
2. Open `chrome://extensions` in Chrome, Edge, Brave, Arc, or another Chromium browser.
3. Enable **Developer mode**.
4. Choose **Load unpacked** and select `extensions/touch-grass`.

The extension opens its manager after first install. Pin **Touch Grass** to the toolbar for quick access.

## Open the local extension store

```sh
npm run store
```

Then open [http://localhost:4173](http://localhost:4173). The local **Add to Browser** flow gives you the exact unpacked-extension path and installation steps. The storefront is ready to deploy at `extensions.lepta.app`; once Touch Grass has a Chrome Web Store URL, the same button can route there.

## Development

```sh
npm test
npm run check
npm run icons:touch-grass
```

Run these commands from the repository root. There is no build step or runtime dependency. After changing a file, use **Reload** on the browser's extensions page.
