# Passwords on your phone (no cloud)

`LocalVault-Viewer.html` is one self-contained file. It opens a `.lvault` export on the device and decrypts it in the browser's memory. It cannot connect to anything: its Content-Security-Policy sets `connect-src 'none'` and `default-src 'none'`, and it loads no fonts, scripts or images from elsewhere. It is read-only and locks after 5 minutes, or 1 minute after you switch apps.

No third party sees your data. The file stays encrypted with Argon2id + AES-GCM everywhere except inside the open viewer.

## Fastest: scan from the laptop (Android, Chrome)

1. On the laptop: LocalVault dashboard → **Backup** → **Send to phone** → **Show QR codes**.
2. On the phone, open the viewer in Chrome, tap **Scan from laptop** and allow the camera.
3. Hold the phone at the moving codes until the bar fills (about 20–60 seconds for a few hundred entries), then enter your master password.
4. Optional: tap **Save this file on the phone** to keep a copy you can open later without scanning.

The codes carry the same encrypted export as a file, so anyone filming the screen still needs your master password. Nothing goes over Wi-Fi, Bluetooth or the internet. The codes stop when you switch tabs. iPhone browsers do not yet offer the built-in QR reader the viewer uses, so on iPhone copy the file instead (below).

## One-time setup (file copy)

1. Build (`npm run build`) or download a release. Check `dist/LocalVault-Viewer.html` against `dist/SHA256SUMS`.
2. In LocalVault → Settings, turn on **automatic export**. It writes encrypted `.lvault` files to `Downloads/LocalVault/`.
3. Get the files to your phone. Pick one:
   - **Syncthing** (recommended): peer-to-peer and end-to-end encrypted, with no account and no cloud storage. Install Syncthing on the PC and either Syncthing-Fork on Android or Möbius Sync on iOS. Share the `Downloads/LocalVault` folder with the phone. The viewer HTML can go in the same folder.
   - **USB cable**: copy the `.lvault` file and the viewer HTML over by hand.
4. On the phone, open `LocalVault-Viewer.html`:
   - **Android:** open it from the Files app with Chrome or Firefox.
   - **iOS:** save it to Files, open it, and choose Safari through the share menu.
5. Tap **Choose your .lvault file**, pick the newest export and enter your master password. The recovery key or the export passphrase also works.

## Notes

- To see recent changes on the phone, export again or let automatic export run. The viewer always shows the file you pick.
- An export made with a passphrase asks for that passphrase instead of the master password.
- Clearing the clipboard after 30 seconds is best-effort. Some phones do not allow pages to clear it.
- Hosting the viewer on GitHub Pages works too, but it is optional. A local file is safer because nobody can change it after you have checked its hash.
