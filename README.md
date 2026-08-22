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
