# Vault format, schema 1

IndexedDB database `localvault`, three stores.

| Store | Record | Readable without a key |
|---|---|---|
| `meta` | header | format, schema, random vault ID, creation time, KDF parameters, salts, sealing public key |
| `entries` | `{v, id, key, data}` | random ID, rounded size |
| `pending` | `{id, at, sealed}` | random ID, capture time, size |

Never-save sites and settings are inside the encrypted settings blob. `storage.local` holds only the private-window choice, capture expiry, whether the recovery key was confirmed, and the unlock back-off counter.

## Keys

```
master password --Argon2id--> slot key --AES-GCM--> vault key (256-bit random)
recovery key (160-bit) --HKDF--> slot key --AES-GCM--> the same vault key
vault key --HKDF--> wrap key, MAC key, export key   (non-extractable)
wrap key --AES-GCM--> one random key per entry --AES-GCM--> entry
```

Argon2id: 64 MiB or more, 3 to 12 iterations chosen to take about 0.6 s, parallelism 1. Files with parameters outside safe bounds are refused. Each AES-GCM message has a random 96-bit IV and associated data naming its purpose, vault and entry, so ciphertexts cannot be swapped. Entries are padded to 256-byte steps.

## Integrity and writes

HMAC-SHA-256 over the canonical header and the SHA-256 of every entry record. It is checked on unlock. On failure the vault is read-only until repaired; entries that authenticate on their own stay readable. Each change is one strict-durability IndexedDB transaction covering the entry and the new header, so a crash leaves the old or the new state.

Replacing the whole database with an older valid copy is not detectable. Pending captures are outside the MAC because they must be added while locked; each is authenticated encryption, but anyone who can write to the profile could add one. You review all of them.

## Pending captures

P-256 ECDH with a fresh sender key, HKDF-SHA-256 (salt: both public keys), AES-256-GCM. The private half is encrypted with the wrap key.

## Export file

JSON: `{format, version, schema, mode, ownerId, createdAt, slots, body}`. Mode `vault` carries the vault's own slots, so the password or recovery key valid at export time opens it. Mode `passphrase` has a fresh key and one passphrase slot. The metadata is bound to the body as associated data.

## Evolution

`src/vault/migrations.ts` maps schema n to n + 1. Newer schemas are refused. Entry IDs are stable UUIDs and each entry has its own key, so pairing or sync can be added without a format break.
