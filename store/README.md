# Publishing FillUp to the Chrome Web Store

Everything the store asks for is in this folder:

- [listing.md](listing.md): listing text
- [privacy-practices.md](privacy-practices.md): privacy tab answers
- [privacy-policy.html](privacy-policy.html): the privacy policy to host
- [images/](images/): screenshots and promo tiles

## 1. Build and test

```sh
npm install                 # once: installs the test browser driver
npm run test:unit
npm run test:package        # builds dist/fillup-1.0.0.zip, then runs all e2e tests on that build
```

Expect `9 unit tests passed` and `27/27 e2e tests passed`. The e2e tests need Microsoft Edge, Chromium or Chrome for Testing, because branded Google Chrome no longer loads extensions from the command line. Set `BROWSER=<path>` to choose one.

## 2. Check it by hand in Google Chrome

Open `chrome://extensions`, turn on Developer mode, click **Load unpacked**, and select `dist/fillup-1.0.0`. Then work through the manual checklist in [../QA-AUDIT.md](../QA-AUDIT.md#manual-checks-before-submitting).

## 3. Finish the privacy policy

1. In `privacy-policy.html`, replace every **[ ]** placeholder (developer name, support email).
2. Host the file at a public URL you control, for example GitHub Pages or your website.

## 4. Submit

1. Register at the [Chrome Web Store Developer Dashboard](https://chrome.google.com/webstore/devconsole). Registration costs a one-time USD 5 fee. If you publish as a company, verify the publisher name and contact email.
2. Click **New item** and upload `dist/fillup-1.0.0.zip` (the zip, not the `.crx`).
3. **Store listing:** fill it in from `listing.md` and upload the images in order.
4. **Privacy practices:** fill it in from `privacy-practices.md` and paste the privacy-policy URL.
5. **Distribution:** choose Public or Unlisted, and the regions.
6. Click **Submit for review**.

Because FillUp runs on all websites (host permissions for `http://*/*` and `https://*/*`), expect an in-depth review. It usually takes a few days, sometimes longer. The permission justifications in `privacy-practices.md` are written to answer the reviewer's questions.

## 5. Releasing an update later

1. Raise `version` in both `manifest.json` and `package.json`. The packager refuses to run if they differ.
2. Optionally refresh the Public Suffix List: `npm run update-psl`.
3. Run step 1 again, then upload the new zip under **Package** in the dashboard.
4. To refresh the screenshots after UI changes, run `node scripts/store-assets.mjs`.
