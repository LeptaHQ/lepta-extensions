# Lepta Extensions

Source for the extension catalog at `extensions.lepta.app` and the browser extensions published through it.

## Repository structure

```text
extensions/
  quiet-feed/        Quiet Feed browser extension
  tab-garden/        Tab Garden browser extension
  touch-grass/       Touch Grass browser extension
store/               Lepta Extensions storefront
scripts/             Repository-level tooling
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

The storefront is dependency-free and ready to deploy from `store/` to Cloudflare Pages with the custom domain `extensions.lepta.app`.

## Deploy to Cloudflare

When importing the repository as a Worker, leave the build command empty and use:

```sh
npx wrangler deploy
```

`wrangler.jsonc` publishes `store/` as static assets. Keep Cloudflare Access disabled for the public extension catalog.
