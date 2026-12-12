# FillUp: Encrypted Autofill & Password Manager

FillUp is a Chrome extension (Manifest V3) that fills in your personal details and your logins on any website. It is also compatible with Edge and Brave. Everything is encrypted with a master password and stays on your device. It has no account, no cloud and no network requests.

- **Identities:** name, email, phone, company, address (with a separate house number), birthday. Several identities, one of them the default.
- **Logins:** username, password and notes for each site, with password history. FillUp offers to save or update a login when you sign in.
- **Generator:** strong passwords using the character sets you choose.
- **Backups:** encrypted export and import.

## Install for development

1. Open `chrome://extensions` (in Edge, `edge://extensions`) and turn on **Developer mode**.
2. Click **Load unpacked** and select this folder, or the `dist/fillup-<version>/` build.
3. A setup tab opens. Create your master password, which must be at least 12 characters.

## Using it

| What | How |
|---|---|
| Save your details | Popup → **Identities** → **+ Add** |
| Fill a form | Popup → Identities → **Fill**, or **Alt+Shift+I** (default identity) |
| Save a login | Popup → Logins → **+ Add**, or sign in on a site and click **Save** on the FillUp bar |
| Fill a login | **Fill** next to the login (the ones for the current site are listed first), or **Alt+Shift+L** |
| Lock now / open in a tab | 🔒 / ⤢ in the popup header |
| Change shortcuts | `chrome://extensions/shortcuts` |

## Security model

| Area | How it works |
|---|---|
| Key derivation | Master password → PBKDF2-SHA256, 600,000 iterations, random 16-byte salt → 256-bit key. The master password must be 12 or more characters, and the master password itself is never stored. |
| Encryption | The whole vault is encrypted with AES-256-GCM, using a fresh random IV on every save. Tampered data or a wrong password fails authentication. |
| Unlocked state | The key lives in `chrome.storage.session`, which is RAM only, cleared when the browser closes, and unreadable by content scripts. The vault auto-locks after inactivity (default 15 min) and when the computer locks. After 5 wrong passwords, unlocking is throttled. |
| Site matching | Logins match by registrable domain from the bundled [Public Suffix List](https://publicsuffix.org/). `mail.google.com` matches `google.com`, but `you.github.io` never matches `attacker.github.io`. IP addresses and `localhost` match on host and port. |
| Network safety | FillUp asks before filling on any non-https page (loopback excepted) and into forms that submit over http. Keyboard shortcuts never fill in those cases. |
| Frame isolation | Data goes only to frames of the page's own site; on a secure page those frames must also be secure. Fills target the exact document that was checked (`documentIds`), so a frame that navigates in between gets nothing. |
| Hidden fields | Fields a person couldn't see are never filled: zero or near-zero opacity, off-page, clipped, `visibility:hidden`, inert, or too small. A form can't silently harvest your address. |
| Saving logins | FillUp offers to save only passwords a person actually typed or pasted (trusted input events). A script-planted value can't trigger a fake "update password". Updates keep the previous 5 passwords, and captured passwords are deleted from memory after 2 minutes. |
| Isolation | Web pages can't talk to FillUp. Vault actions are accepted only from FillUp's own pages, and the save prompt only from the top frame. `externally_connectable` is closed. |
| No network | The extension pages' CSP includes `connect-src 'none'` and `default-src 'self'`, and there is no remote code. |

Nobody can recover a forgotten master password. Export a backup regularly (Settings → Backup); backups stay encrypted.

## Project layout

```
manifest.json        MV3 manifest
background.js        Service worker: vault, encryption, locking, fill checks, save prompts
content.js           Runs on web pages: field detection, filling, login capture, save bar
lib/crypto.js        PBKDF2 + AES-GCM (Web Crypto)
lib/domain.js        Site matching (Public Suffix List), URL validation, secure-page checks
lib/psl-data.js      Generated Public Suffix List data (MPL-2.0)
lib/generator.js     Password generator and strength meter
popup/               Popup UI (also used as a full tab)
icons/               Extension icons (scripts/make-icons.ps1)
tests/               Unit, end-to-end and mutation tests
scripts/             Packaging, CRX packing, store images, PSL update, icon drawing
store/               Chrome Web Store listing, privacy policy and images
keys/                CRX signing key (created by npm run crx; git-ignored, keep it private)
```

## Development

```sh
npm install              # installs playwright-core for the e2e tests
npm run test:unit        # crypto, site matching, URL validation, generator
npm run test:e2e         # drives the real extension in a browser
npm run package          # dist/fillup-<version>.zip for the store, plus an unpacked copy
npm run test:package     # package, then run the e2e tests against the packaged build
npm run test:mutants     # put each fixed vulnerability back, one at a time; a test must fail
npm run crx              # dist/fillup-<version>.crx for sideloading (see "CRX file" below)
npm run update-psl       # refresh lib/psl-data.js from publicsuffix.org
node scripts/store-assets.mjs   # regenerate the store screenshots
```

The e2e tests need Microsoft Edge, Chromium or Chrome for Testing, because branded Google Chrome 137 and later ignore `--load-extension`. They find Edge automatically on Windows. Set `BROWSER=<path to executable>` to use another browser.

See [QA-AUDIT.md](QA-AUDIT.md) for the latest audit, and [store/README.md](store/README.md) for publishing.

## CRX file

`npm run crx` packs the build into `dist/fillup-<version>.crx`, signed with `keys/fillup-crx.pem`. The first run creates the key, which is git-ignored and never packaged. Back it up and keep it private: it fixes the extension's ID. With a new key, the next CRX installs as a different extension.

Chrome on Windows and macOS installs extensions only from the Chrome Web Store. Its documentation says: "Linux is the only platform where Chrome users can install extensions that are hosted outside of the Chrome Web Store." Edge's documentation lists no way to install a local CRX file on Windows either. On Windows and macOS, use **Load unpacked** with `dist/fillup-<version>/`, or publish through the Chrome Web Store (choose **Unlisted** if only people with the link should find it). The store upload is the `.zip`, not the `.crx`.

A copy installed from the CRX has a different extension ID from an unpacked copy, so it starts with an empty vault. Export a backup from the old copy first, then import it into the new one.

Since the project folder now holds the private key, load unpacked from `dist/fillup-<version>/` rather than from the project folder.

## Limitations

- Copied passwords stay on the clipboard until you copy something else.
- Field detection is heuristic (English and German labels). Unusual forms may need a manual touch.
- Custom dropdowns that hide the real `<select>` element, and fields inside closed shadow DOM, are not filled.
- Subdomains of one site share logins (`a.example.com` and `b.example.com`). There is no per-login exact-host option yet.
- No sync between devices (by design), and no import from other password managers yet.

## License notices

The bundled Public Suffix List is MPL-2.0. See [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
