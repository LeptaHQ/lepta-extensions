# Lepta Extensions

Source for the extension catalog at `extensions.lepta.app` and the browser extensions published through it.

## Repository structure

```text
extensions/
  sini/              Sini watch-party extension
  touch-grass/       Touch Grass browser extension
store/               Lepta Extensions storefront
scripts/             Repository-level tooling
worker/              Cloudflare Worker and Sini room Durable Object
```

Every extension is self-contained under `extensions/<slug>/`, including its manifest, runtime files, assets, and tests.

## Open the local store

```sh
npm run store
```

Then open [http://localhost:4173](http://localhost:4173). The local **Add to Browser** flow points Chrome to the correct extension subdirectory.

## Development

```sh
npm test
npm run check
npm run icons
```

The storefront and extensions are dependency-free. Sini uses a Cloudflare Worker with a SQLite-backed Durable Object for short-lived realtime rooms.

## Package releases

Create clean Chrome Web Store upload ZIPs and the storefront download copies:

```sh
npm run package:extensions
```

Versioned upload packages and complete submission kits are written to `dist/`. Stable beta-download copies are written to `store/downloads/`. A Chrome Web Store upload ZIP has `manifest.json` at its root and excludes tests, generators, and repository documentation.

After each listing is published, configure `TOUCH_GRASS_STORE_URL` and `SINI_STORE_URL` on the Cloudflare Worker. **Add to Browser** then sends users to the official listing; until then, the storefront offers the ZIP with accurate extract-and-load instructions.

Use `https://extensions.lepta.app/privacy.html` as the public privacy-policy URL in the Chrome Web Store listings.

### Chrome Web Store handoff

1. Create an item in the [Chrome Web Store Developer Dashboard](https://chrome.google.com/webstore/devconsole).
2. Upload `dist/sini-1.0.5.zip` or `dist/touch-grass-1.0.0.zip`.
3. Copy the prepared listing answers, 1280×800 screenshots, and 128×128 icon from the matching `dist/*-chrome-web-store/` kit.
4. Complete the privacy form truthfully: Touch Grass data stays in extension storage; Sini uses display names, room/media metadata, playback state, chat, reactions, and presence only to provide temporary watch parties.
5. Submit for review. After approval, set the matching Worker store URL variable and redeploy.

Run the full local stack in two terminals:

```sh
npm run worker
npm run store
```

## Deploy to Cloudflare

When importing the repository as a Worker, leave the build command empty and use:

```sh
npx wrangler deploy
```

`wrangler.jsonc` publishes `store/` as static assets, routes `/api/sini/*` through the Worker, and provisions the `SiniRoom` Durable Object. Keep Cloudflare Access disabled so invitation links and extension WebSockets remain public.
