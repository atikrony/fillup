# Privacy practices tab

Answers for **Developer Dashboard → your item → Privacy practices**. Reviewers read these, so keep them factual.

## Single purpose

> FillUp stores the user's personal details and website logins in an encrypted vault on their device and fills them into web forms when the user asks.

## Permission justifications

| Permission | Justification to paste |
|---|---|
| `storage` | Stores the user's encrypted vault and settings on the device. While the vault is unlocked, the encryption key is kept in memory-only session storage, which is cleared when the browser closes. |
| `scripting` | Fills the user's saved details into the current page when the user clicks Fill or presses a FillUp keyboard shortcut. Before filling, it checks which frames of the page belong to the page's own site, so embedded third-party frames never receive data. |
| `alarms` | Locks the vault automatically after the inactivity period the user chose, and deletes unsaved captured logins after two minutes. |
| `idle` | Locks the vault when the user's computer is locked. This is a setting, on by default. |
| `favicon` | Shows website icons next to saved logins, read from the browser's own icon cache. FillUp makes no network requests. |
| Host permissions `http://*/*`, `https://*/*` | FillUp works on any website where the user fills in forms or signs in. Its content script finds form fields and, when the user signs in, offers to save the login they typed. Data is only filled when the user asks, and only into frames of the page's own site. Nothing is sent anywhere outside the extension. |

## Remote code

**No, I am not using remote code.** All JavaScript is included in the package. The extension pages' Content Security Policy is `script-src 'self'; connect-src 'none'`, so they cannot load code or make network requests.

## Data usage

FillUp handles the data below only on the user's device. It is encrypted at rest and never sent to the developer or anyone else. The conservative choice is to declare it. Tick:

- **Personally identifiable information**: name, address, email address, phone number and birthday that the user enters as an identity.
- **Authentication information**: usernames and passwords the user saves.

Leave every other category unticked. FillUp does not collect health, financial, communication, location or web-history data, user activity, or website content.

Tick all three certifications:

- I do not sell or transfer user data to third parties, outside of the approved use cases.
- I do not use or transfer user data for purposes that are unrelated to my item's single purpose.
- I do not use or transfer user data to determine creditworthiness or for lending purposes.

## Privacy policy URL

Host `store/privacy-policy.html` on a public site you control, for example GitHub Pages or your company website. Fill in the contact details marked **[ ]** first, then paste the URL here.
