# Link Scrub

Link Scrub removes recognized marketing and click-tracking parameters from links while preserving the destination, unknown and functional query data, query ordering, fragments, credentials, and ports.

It cleans regular `http` and `https` anchors as pages load, watches for links added later, and can replace a tracked current-page URL through the History API without reloading. Non-web schemes such as `mailto:`, `tel:`, `javascript:`, `data:`, and `blob:` are never changed.

## Built-in coverage

The conservative built-in matcher removes every case variation of:

- `utm_*`
- `fbclid`, `gclid`, `dclid`, `msclkid`, `ttclid`, and `twclid`
- `mc_cid`, `mc_eid`, `igshid`, `vero_conv`, and `vero_id`
- `_hsenc`, `_hsmi`, `mkt_tok`, `oly_anon_id`, and `oly_enc_id`
- `rb_clickid` and `s_cid`

Unknown parameters remain untouched. Additional exact parameter names and excluded hostnames can be managed from the settings page.

## Privacy

Link Scrub has no network calls, analytics, accounts, or remote configuration. Settings and aggregate cleanup totals use local extension storage only.
Its content runtimes are injected in Chrome's isolated world and are not
published as web-accessible resources.

## Permissions

- `storage` keeps settings and local totals.
- `activeTab` lets the popup inspect and request a one-time cleanup from the tab the user opened it on.
- `clipboardWrite` powers the popup’s **Copy clean link** action.
- The content script runs on `http` and `https` pages so it can clean existing and dynamically added links.

## Install locally

1. Open `chrome://extensions`.
2. Enable **Developer mode**.
3. Choose **Load unpacked**.
4. Select `extensions/link-scrub`.

## Development

Run these commands from the repository root:

```sh
node extensions/link-scrub/scripts/generate-icons.mjs
node --test extensions/link-scrub/tests/*.test.js
find extensions/link-scrub -name '*.js' -exec node --check {} \;
node extensions/link-scrub/scripts/smoke-test.mjs
```

The smoke test launches an isolated unpacked Chrome profile against a local HTTP
page. Set `CHROME_PATH` when Chrome is not installed in a standard location.
