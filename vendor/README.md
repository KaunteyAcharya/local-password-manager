# Vendored dependencies

| Path | Package | Version | License |
|---|---|---|---|
| argon2 | hash-wasm (argon2 UMD build) | 4.12.0 | MIT |
| zxcvbn | zxcvbn | 4.4.2 | MIT |
| tldts | tldts (Public Suffix List embedded) | 7.0.17 | MIT |
| preact | preact + hooks | 10.26.9 | MIT |

Files are copied from the npm packages with `sourceMappingURL` lines removed. The `.d.ts` files for argon2, zxcvbn and tldts are ours.
`vendor/SHA256SUMS` pins the contents; `npm run check` fails if a file changes.
