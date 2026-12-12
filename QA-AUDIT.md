# FillUp 1.0.0: QA audit

| | |
|---|---|
| Date | 4 December 2026 |
| Build | `dist/fillup-1.0.0.zip`, sha256 `65bac7b5ac4a1f960f432de78469629fb93669882e69ea49574b1bf8697794fe` (reproducible) |
| Scope | All extension code (manifest, service worker, content script, popup, libraries), packaging, and Chrome Web Store readiness |
| Test environment | Windows 10 Pro 19045 · Microsoft Edge 158.0.4370.45 (Chromium, headless) · Node 24.22 · Python 3.15 · playwright-core 1.65.2 |

## Verdict

**Ready to submit once the manual checks below pass in Google Chrome.**

- **28 defects found in the pre-audit build, all fixed:** 13 security (S1–S13), 11 bugs (B1–B11) and 4 release gaps (R1–R4).
- **2 improvements added:** I1 and I2.
- **1 gap found in the new test suite during the audit, fixed:** T1.
- **Automated tests:** all 9 unit tests pass, and all 27 end-to-end tests pass against the packaged build.
- **Mutation check:** I put 9 security protections back into their vulnerable form, one at a time, in a copy of the code. A test failed every time.
- **Not everything is automated:** 8 fixes have no automated test, and 4 more are tested only in part. See [Not covered by automation](#not-covered-by-automation).
- **Browser:** the automated tests ran in Microsoft Edge, which uses the same engine as Chrome. Branded Google Chrome 137 and later refuse extensions loaded from the command line, so the final check in Chrome itself is manual.

## Method

1. **Code review:** every file, for security and correctness, plus an independent second review of the plan and of this audit.
2. **Unit tests** (`tests/unit.mjs`): encryption round trip and tamper detection, Public Suffix List matching, secure-page rules, URL validation, password generator.
3. **End-to-end tests** (`tests/e2e.mjs`): the real extension in a real browser, driven through the popup and real web pages served locally. Test hostnames map to the local server, so the tests cover http pages, cross-site iframes and insecure form targets.
4. **Mutation check** (`npm run test:mutants`, [tests/mutants.mjs](tests/mutants.mjs)): each fixed vulnerability is put back into a temporary copy of the code, one at a time, and a test must fail.
5. **Visual check:** screenshots of the popup, the save bar (including on a page with `style-src 'none'`), and the store images.

"Verified by: code review" below means no automated test exercises that behavior.

## Findings

Severity: **High** means data can reach the wrong party with ordinary use. **Medium** needs an attacker-controlled page or network. **Low** means defense in depth or limited impact.

### Security defects

| ID | Sev. | Finding | Fix | Verified by |
|---|---|---|---|---|
| S1 | High | **Shared-hosting credential leak.** Sites were matched on their last two name parts, so `you.github.io` and `attacker.github.io` (also Heroku, Netlify, Vercel, Blogspot…) counted as one site and were offered each other's passwords. | Bundled the Public Suffix List (10,537 rules, including the private section). Logins match on the registrable domain. IP addresses and `localhost` match on host and port. | Unit tests (github.io, herokuapp, netlify, blogspot, `*.kawasaki.jp`, `!www.ck`, IDN); mutant M4 |
| S2 | High | **HTTPS downgrade.** A login saved for `https://site` was filled into `http://site` with no warning, which is exactly the page a network attacker would inject. | Any fill on a non-https page (loopback excepted) asks first. Keyboard shortcuts never fill there and open the popup instead. On secure pages, only secure frames receive data. | e2e "asks before filling on an http page" (shortcut path: code review); mutant M2 |
| S3 | Medium | **Hidden-field harvesting.** A form showing only "email" could collect phone, address and birthday through invisible fields: opacity 0, off-screen, clipped, or inside a hidden container. | Fields are filled only if a person could see them: opacity (including parents, under 0.1), off-page position, `clip`/`clip-path`, overflow-clipped parents, `visibility`, `inert`, and fields under 10 × 8 px. | e2e "never fills invisible fields" (7 variants); mutant M3 |
| S4 | Medium | **Forged "Update password".** A page script could put any value in a password field and submit it. One click on "Update" then overwrote the real saved password, with no way back. | Only passwords that arrived through trusted input events (typed or pasted) are offered for saving. Every password change keeps the previous 5 in history, visible in the login editor. | e2e "ignores credentials planted by page scripts" and "keeps the old one in history"; mutant M1 |
| S5 | Medium | **Insecure form targets.** A login form on an https page that posts to `http://` was filled silently. | The probe checks the form `action` and `formaction` before filling and asks first. | e2e "asks before filling a form that submits over http"; mutant M5 |
| S6 | Medium | **Race between check and fill.** A frame was checked by `frameId` and then filled by `frameId`. A frame that navigated in between kept its id and received the data. | Fills target the exact `documentId` that was checked. A navigated frame is a new document and gets nothing. | Code review (not reproducible deterministically) |
| S7 | Low | **Login without a website was filled anywhere.** A login saved with no URL was filled on any site without asking. | Now asks ("This login has no website saved…"). | e2e "asks before filling another site's login" |
| S8 | Low | **Weak sender checks for the save prompt.** Any frame could ask for or answer it, and captured passwords stayed in memory until the vault locked. | Only the top frame may see or answer the prompt. Unanswered captures are deleted after 2 minutes by an alarm, and all are wiped on lock. | Code review; e2e checks the capture is removed after saving |
| S9 | Low | **Unsafe backup import.** An older backup overwrote newer items, a crafted file with a huge iteration count could hang the extension, and arbitrary fields were copied in. | Merge keeps the newer copy (by `updated`). Iterations are bounded (100k–10M). Fields are whitelisted. | e2e "import keeps newer items", "rejects crafted backups quickly"; mutants M7, M8 (field whitelist: code review) |
| S10 | Low | **Weak master password allowed** (8 characters minimum). | Minimum 12 characters at setup and change (never enforced at unlock, so existing vaults still open), plus a warning for guessable passwords. | e2e "rejects a master password shorter than 12 characters" |
| S11 | Low | **No network lockdown.** FillUp's own pages and service worker could make network requests if code were ever injected, and other extensions were not explicitly refused. | CSP `default-src 'self'; connect-src 'none'; form-action 'none'; frame-ancestors 'none'`. `externally_connectable` closed. | e2e "extension pages and the service worker cannot make network requests"; mutant M9 (with the CSP loosened, both requests go through). Export still works and web pages have no channel to the extension. Refusing other extensions: manifest review |
| S12 | Low | **More permissions than needed.** `activeTab` was redundant, and `<all_urls>` also covered `file://` and other schemes. | Removed `activeTab`; host access limited to `http://*/*` and `https://*/*`. | Manifest review; all e2e tests pass with the reduced permissions |
| S13 | Low | **Page markup could break FillUp's lookups** (DOM clobbering, such as `<input name="querySelectorAll">`). | DOM calls go through the built-in prototypes. | Code review |

### Bugs

| ID | Finding | Fix | Verified by |
|---|---|---|---|
| B1 | Invalid website addresses were accepted (`foo bar`, `javascript:…`), and logins then matched nothing. | Validated in the popup and the background. Credentials and `#fragments` are stripped from URLs. | Unit tests; e2e "rejects an invalid website address" |
| B2 | The username went into the wrong field, such as a newsletter email box, on pages without a `<form>` and on two-step logins. | Same form only (or fields before the password); explicit `autocomplete` and username-like labels first. | e2e "puts the username in the login field, not a newsletter box" |
| B3 | Fields inside shadow DOM were missed when saving logins, because events are retargeted to the host. | Uses `composedPath()`. | Code review |
| B4 | A phone number in a `type=number` field ended up empty but was counted as filled, and `maxlength` was ignored. | Values are fitted to the field, or the field is skipped rather than truncated. | e2e "respects number fields and maxlength" |
| B5 | The save bar was styled by an inline `<style>` element, which a strict page CSP can block. | Uses a constructed stylesheet. | e2e and screenshot on a `style-src 'none'` page |
| B6 | The "default" identity badge rendered as a full-width bar (overly broad CSS selector). | Selector scoped. | Visual check |
| B7 | Dialogs couldn't be closed with Escape or a backdrop click, and focus wasn't restored. | Added both, and focus is restored. | Code review |
| B8 | A too-short master password was blocked by the browser's own validation, which hid FillUp's explanation. | FillUp validates and explains. | e2e |
| B9 | After an extension update, open tabs kept running the old content-script code. | Version check on re-injection. | Code review |
| B10 | Typing before a page finished loading wasn't seen, so no save prompt appeared. | Content script runs at `document_start`. | Code review (the tests type after the page has loaded) |
| B11 | Accessibility gaps: icon buttons without labels, tabs without roles, messages not announced. | ARIA labels, tab roles, live region for messages. | Code review |

### Release gaps

| ID | Finding | Fix |
|---|---|---|
| R1 | No store listing, privacy policy, privacy-tab answers or store images. | `store/` folder: listing, permission justifications, privacy policy (Markdown and HTML), 5 screenshots and 2 promo tiles made from the real UI. |
| R2 | The 128 px icon had no padding (store guideline: 96 px artwork + 16 px). | Icon redrawn (`scripts/make-icons.ps1`). |
| R3 | No packaging step. | `scripts/package.py` checks the manifest against store limits, checks every referenced file exists, and rejects remote or dynamic code. It writes a reproducible zip with forward-slash paths. |
| R4 | Tests lived outside the project. | `tests/` with npm scripts: `test:unit`, `test:e2e`, `test:package` (builds the zip, then tests that exact build for the manifest's current version) and `test:mutants` (the mutation check). |

### Improvements added

| ID | Improvement |
|---|---|
| I1 | "Forgot your master password?" on the lock screen. It explains that the password can't be recovered and offers to erase and start over (previously a dead end). |
| I2 | A setup tab opens on first install. |

### Test-suite gap found during the audit

| ID | Finding | Fix |
|---|---|---|
| T1 | The cross-site iframe test also passed with the site check removed (mutant M6), because the scheme filter blocked that frame anyway. | Added a secure cross-site frame, so only the site check can block it. M6 is now caught. |

## Test results

| Suite | Result |
|---|---|
| Unit (`npm run test:unit`) | **9 / 9 passed** |
| End-to-end on the packaged build (`npm run test:package`) | **27 / 27 passed** |
| Mutation check (`npm run test:mutants`) | **9 / 9 caught**, each by the test written for it: M1 trusted-input gate · M2 http-page warning · M3 visibility check · M4 Public Suffix List · M5 insecure form check · M6 cross-site frame filter · M7 import merge · M8 iteration bound · M9 extension CSP |

The end-to-end tests cover:
- setup and the length rule
- invalid URLs
- encryption at rest
- identity fill on a German form, with select and date fields
- 7 kinds of invisible field
- number and maxlength fields
- same-site vs cross-site iframes
- username placement next to newsletter boxes
- the login warnings: another site, no website, http page, http form
- save, forged save and update with history
- the save bar under a strict CSP
- lock, unlock and throttling
- export download, import merge, crafted backup, password change
- page isolation and popup console errors
- network requests from extension pages and the service worker (blocked).

## Not covered by automation

- **Google Chrome itself.** See the manual checks.
- **The toolbar popup's detection of the current page.** The e2e tests use the popup opened as a tab, and the store-image script fakes the current tab. Only the toolbar popup produces the "For this site" list, the site label and the **Fill** buttons. With `activeTab` removed, that list relies on host permissions to read the tab's URL. The tests show that mechanism works, because they find tabs by URL from an extension page, but the popup's own lookup is only checked manually.
- **The keyboard shortcuts**, and the popup they open (`chrome.action.openPopup` needs Chrome 127 or later).
- **The auto-lock timer** firing, and locking when the computer locks.
- **Real-world sites** with complex sign-in flows (multi-step logins, heavy React or Vue forms).
- **Fixes without an automated test.** S6, S13, B3, B7, B9, B10 and B11 were checked by code review, and B6 by eye in screenshots. Parts of S2 (the shortcut path), S8 (the top-frame rule and the 2-minute expiry), S9 (the field whitelist) and S11 (refusing other extensions) are untested too. S6, S8, B9 and B10 are hard to automate: they need a navigation race, a compromised renderer, an extension update with tabs open, or typing during page load. The rest simply have no test yet.
- **macOS and Linux**, and performance on very large pages.

## Manual checks before submitting

In **Google Chrome**, load the build via `chrome://extensions` → Developer mode → **Load unpacked** → `dist/fillup-1.0.0`.

- [ ] The extension card shows no **Errors** button, and the setup tab opens on install.
- [ ] Create a master password, add an identity, and fill a real checkout or sign-up form. Check every value.
- [ ] Sign in to a site you use. **Save** on the bar stores the login.
- [ ] **Open the toolbar popup on that site:** the header shows the site, the login is listed under "For this site", and **Fill** works after you sign out.
- [ ] **Alt+Shift+L** fills the login on that site.
- [ ] On an `http://` site, the popup header says "Not secure", the popup asks before filling, and **Alt+Shift+L** opens the popup instead of filling.
- [ ] Change a password on a site. **Update** stores it, and the login's password history shows the old one.
- [ ] Lock with 🔒. **Alt+Shift+L** now opens the popup on the lock screen.
- [ ] Set auto-lock to 1 minute and wait: the vault locks. Lock the computer (Win+L): the vault is locked when you return.
- [ ] Close and reopen the browser: FillUp is locked.
- [ ] Export a backup, erase the vault, set up again and import the backup: everything is back.

## Known limitations (accepted for 1.0)

- Copied passwords are not cleared from the clipboard automatically.
- Field detection is heuristic (English and German). Unusual forms may need a manual touch.
- Custom dropdowns that hide the real `<select>` are not filled. This follows from the invisible-field rule (S3).
- Fields inside closed shadow DOM are neither filled nor captured.
- All subdomains of a site share logins (`a.example.com` / `b.example.com`). This is the standard behavior; there is no per-login exact-host option yet.
- "Never save" entries created before this release for shared-hosting sites (such as `github.io`) no longer match the new, narrower site keys. The save prompt may appear there once more.
- Unlock throttling protects the UI only. Against an offline attack on a copied browser profile, the protection is the PBKDF2 cost plus the strength of the master password.
- No sync between devices (by design) and no import from other password managers yet.

## Recommended next steps

1. Clear the clipboard after copying a password (offscreen document with `clipboardWrite`).
2. Import from Chrome, Bitwarden and other password managers (CSV).
3. An optional exact-host matching mode per login.
4. A memory-hard key derivation (Argon2id) in a future vault format version.
