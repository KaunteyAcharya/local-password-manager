# LocalVault

A browser extension that keeps the passwords and account details you create, encrypted on your own computer. No servers, no accounts, no telemetry and no network code. Apache-2.0.

## What it does

- Offers to save when you submit a sign-up or password-change form. Nothing is saved until you approve it in the extension.
- Stores logins, 2FA secrets and backup codes, recovery details, Wi-Fi, licenses, API keys, bank accounts, cards, notes, identity documents and a digital will.
- Keeps every replaced password in history.
- Shows an account inventory, health checks, a recovery tracker and a Proof screen.
- Exports to one encrypted `.lvault` file, and imports from it or from Chrome, Edge, Firefox, Bitwarden and KeePass files.
- Opens exports read-only on your phone with `LocalVault-Viewer.html`, a single offline file with no network access. Send it from the dashboard by moving QR codes, with no network or other apps. See [docs/PHONE.md](docs/PHONE.md).

It fills only when you click Fill, Log in or the key button. It does not sync through any server.

## Install from source

Needs Node 24.

```bash
npm ci --ignore-scripts
npm run build
```

- Chrome or Edge: open the extensions page, turn on developer mode, choose **Load unpacked** and pick `dist/chrome` or `dist/edge`.
- Firefox 140+: open `about:debugging`, **This Firefox**, **Load Temporary Add-on**, and pick `dist/firefox/manifest.json`. Firefox discards temporary add-ons, and may discard their data, when it closes.

Then set a master password, save the recovery key and turn on automatic capture.

**Where the data lives:** in the browser profile's IndexedDB. Removing the extension or clearing its data deletes the vault, so export often.

## Permissions

| Permission | When | Why |
|---|---|---|
| `storage` | install | Lock and capture preferences |
| `alarms` | install | Delete expired captures |
| `idle` | install | Auto-lock |
| `scripting` | install | Register the capture script if you turn capture on |
| `clipboardWrite` | install | Copy on request, then clear |
| `offscreen` (Chromium) | install | Clear the clipboard after the popup closes |
| `*://*/*` | optional, asked when you turn on capture | Read sign-up and password-change forms when you submit them |
| `downloads` | optional, asked for automatic export | Save encrypted exports |

`'wasm-unsafe-eval'` in the content security policy lets the bundled Argon2id run as WebAssembly. JavaScript `eval` stays blocked.

## Verify it

```bash
npm run verify -- dist/localvault-0.1.0-chrome.zip
```

This recomputes the build hash shown on the Proof screen. Pass a folder to check an unpacked or installed copy. Building the same commit twice gives identical zips; `dist/SHA256SUMS` lists them.

To watch for traffic, open the extension's service worker from the extensions page and use its Network tab.

## Development

| Command | Does |
|---|---|
| `npm run ci` | Type check, unit tests, build, static checks and a self-test of those checks |
| `npm run e2e` | Drives real Chrome in a throwaway profile (`BROWSER` picks another Chromium) |
| `node scripts/static-check.mjs --update-vendor` | Re-pins `vendor/` after a reviewed change |

Releases: build from a clean tag, sign `SHA256SUMS`, and attach it with the zips. See [docs/STORE_CHECKLIST.md](docs/STORE_CHECKLIST.md).

More: [vault format](docs/VAULT_FORMAT.md), [threat model](THREAT_MODEL.md), [security policy](SECURITY.md), [privacy](PRIVACY.md), [roadmap](docs/ROADMAP.md).

## Known limits

- Sites that create accounts without submitting an HTML form, or that use forms inside shadow DOM, are not captured. Add those by hand.
- Multi-step sign-ups give only the fields visible at the step with the password.
- Captures from pages are offered on submit, before the site accepts the password. Discard it if the site rejects it.
- Firefox may stop the background page after about 30 seconds of inactivity, which locks the vault sooner than the setting.
