# Threat model

## Protects against

| Threat | How |
|---|---|
| Someone copies your browser profile or a backup | Everything is encrypted. Argon2id slows password guessing |
| Server breach | There is no server |
| Web pages reading the vault or tricking you with overlays | The only thing drawn in pages is the key button, inside a closed shadow root the page cannot read; it lists usernames only for the page's own site and reacts only to real clicks. Filling happens only on your click (key button, popup Fill or Log in), only on the site the login was saved for, and pages cannot message the extension |
| Scripted or decoy form submissions | Needs a trusted submit after a real click or key press; hidden fields are skipped; the site comes from the browser, not the page |
| Edited, swapped or removed entries on disk | Integrity tag on the whole vault, checked on unlock |
| The extension sending data out | `connect-src 'none'`, no network code, and a build that fails if any appears |

## Does not protect against

- **Malware or infostealers on your computer.** They can log your master password or read memory while the vault is unlocked.
- **A compromised browser or a malicious extension with access to your sites.** It can see what you type into pages.
- **A compromised website** reading the password you type into it.
- **A malicious update** to this extension. Check hashes, or load it unpacked from source.
- **A weak or shared master password**, or a recovery key someone else finds. The on-screen back-off slows guessing in the extension only; someone with a copy of the data is limited by Argon2id alone.
- **Rollback.** Someone who can write to your profile can restore an older valid vault.
- **Lost data.** Lose the profile and have no export, or lose both the master password and recovery key, and it is gone.
- **Old exports.** They keep opening with the secrets they were made with.

## Limits worth knowing

- JavaScript cannot reliably erase strings. Byte buffers are zeroed; typed passwords may stay in memory until the browser reclaims them.
- Argon2id comes from bundled WebAssembly because WebCrypto does not have it. All other cryptography is WebCrypto.
- Clipboard clearing overwrites whatever is there. Clipboard history tools, including Windows clipboard history, can keep a copy.
- The keys stay in the background worker's memory while unlocked. If the browser stops the worker, the vault locks.
- The capture script runs in web pages in an isolated world, where the page's policy applies rather than the extension's. Its "no network" property rests on the code and the static checks.
- The health and recovery screens load your entries into the dashboard page while you view them.
- The Proof counter reads browser resource timing. It supports the policy but does not replace checking it yourself.
