# Third-party notices

## Public Suffix List

`lib/psl-data.js` is generated from the Public Suffix List, version `2026-12-03_12-11-11_UTC`, by `scripts/build-psl.mjs`. The generator converts internationalized rules to their ASCII (punycode) form and makes no other changes.

- Source: https://publicsuffix.org/list/public_suffix_list.dat
- Project: https://publicsuffix.org/
- License: Mozilla Public License 2.0, https://mozilla.org/MPL/2.0/

The Public Suffix List is maintained by Mozilla and its contributors. Its Source Code Form is available at the source URL above.

No other third-party code is included in the extension. `playwright-core` is used only by the development test scripts and is not part of the published package.
