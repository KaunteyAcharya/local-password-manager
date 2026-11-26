# Store submission

## Listing copy

**Name:** LocalVault: local-only password and account keeper

**Summary:** Saves the passwords and account details you create, encrypted on your own computer. No servers, no accounts, no network.

**Single purpose:** Keep an encrypted, local-only record of the user's passwords and account details.

**Description:**
LocalVault offers to save your details when you create an account or change a password. You review each one first. Everything is encrypted on your computer with a key only you hold.

- Logins, 2FA codes, recovery details, Wi-Fi, licenses, cards, notes and more
- Every old password kept in history
- Account inventory and local health checks
- Encrypted export and import
- A Proof screen showing permissions, policy and build hash
- Open source

No autofill, no sync, no account, no tracking. If you lose both your master password and recovery key, your data cannot be recovered.

## Permission justifications

- **Host access `*://*/*` (optional):** Users create accounts on any website, so the form-capture script cannot be limited to a list. It is requested at runtime only when the user turns on capture. The script reads fields only when the user submits a sign-up or password-change form, sends them only to the extension's own background worker, and makes no network requests. The same script shows a small key button in sign-in boxes (closed shadow root) and fills a saved login for that site when the user clicks it. **activeTab** lets the popup fill the current tab on request.
- **scripting:** registers and removes that packaged script as the user turns capture on or off. No remote code.
- **storage:** non-sensitive preferences.
- **alarms:** deletes expired unreviewed captures.
- **idle:** locks the vault when the computer is idle or locked.
- **clipboardWrite:** copies a value the user chooses and clears it later.
- **offscreen (CLIPBOARD):** clears the clipboard after the popup has closed.
- **downloads (optional):** saves encrypted exports if the user turns on automatic export.
- **Remote code:** No. WebAssembly (Argon2id) is bundled in the package.

## Data-use form

The form covers data an extension handles, even locally. Read the current wording when you submit. Expected answers: authentication information, personally identifiable information, financial and payment information (if cards or bank accounts are stored), and website content are **handled locally and not transmitted**. Tick all three certifications. Privacy policy: the public URL of PRIVACY.md.

Firefox: `data_collection_permissions` is `none`. Supply the source and build steps from README, as the bundle is generated.

## Rejection risks

| Risk | Mitigation |
|---|---|
| Broad host access | Optional, runtime, justified above; capture is the core feature |
| Collecting passwords from pages | Review before save, disclosure before the permission prompt, sign-in forms ignored, nothing transmitted |
| Looks like a credential stealer to automated review | Unminified code, public source, no network code, strict policy |
| `wasm-unsafe-eval` | Bundled Argon2id only; explained in the listing notes |
| Single purpose too wide | Describe all record types as one encrypted vault |
| Name conflict | Check trademarks and store names for "LocalVault" first |

## Screenshots (1280x800, invented data)

- [ ] Review screen in the popup
- [ ] Entries
- [ ] Health checks
- [ ] Recovery tracker
- [ ] Proof screen
- [ ] Setup with recovery key (example key)
- [ ] 440x280 promo tile

## Before submitting

- [ ] Final name chosen; replace the Firefox ID `localvault@localvault.example`
- [ ] Version raised, `npm run ci` and `npm run e2e` pass
- [ ] Firefox tested by hand: setup, capture, lock, clipboard, auto-export
- [ ] Real permission prompts tested in Chrome and Edge (the automated run pre-grants site access)
- [ ] Tested on at least 20 real sign-up sites
- [ ] Keyboard-only and screen reader pass
- [ ] Privacy policy published at a public URL
- [ ] GitHub private vulnerability reporting on; signing key fingerprint in SECURITY.md
- [ ] Zips built on a clean checkout, `SHA256SUMS` signed, hashes match CI
- [ ] 2-step verification on every store account
- [ ] Independent review of `src/crypto` and `src/vault`
