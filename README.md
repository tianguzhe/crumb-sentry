# <img src="icons/crest-64.png" width="36" height="36" alt=""> CrumbSentry

[![Install on Microsoft Edge](docs/edge-addons.svg)](https://microsoftedge.microsoft.com/addons/detail/crumbsentry/fdcfnhdbaljboghladnkagimfaoegllg)

A cookie editor for Microsoft Edge and Google Chrome. Open the popup to inspect, edit or clear cookies for the current site, or back them up to your own server.

[Privacy policy](PRIVACY.md) · [Permissions](store/permissions.md) · [Security](SECURITY.md) · [MIT license](LICENSE)

## Install

### Microsoft Edge

[Get CrumbSentry from Microsoft Edge Add-ons](https://microsoftedge.microsoft.com/addons/detail/crumbsentry/fdcfnhdbaljboghladnkagimfaoegllg). Select **Get**, then **Add extension**.

### Manual install for Chrome or Edge

1. Download the extension ZIP from the [latest release](https://github.com/tianguzhe/crumb-sentry/releases/latest) and extract it, or clone this repository.
2. Open `edge://extensions/` or `chrome://extensions/` and enable **Developer mode**.
3. Choose **Load unpacked** and select the folder containing `manifest.json`.
4. Open an HTTP or HTTPS site, then select CrumbSentry in the extensions menu.

No build step is required. After updating the files, reload the extension and refresh the site.

## Manage cookies

- Search by name, value, domain or path. Filter by session or persistent cookies.
- Add, edit or delete cookies. Leave **Expires** blank for a session cookie.
- Import a JSON array with a name and value for each cookie. Existing cookies may be overwritten.
- Export the filtered list as JSON. The report excludes values and cannot be reimported.

Only manage cookies on sites you are authorized to access.

## Back up and restore

1. Set up the [self-hosted backup server](backend/README.md) and give it an HTTPS address. Open `/admin/` on the server to create a user and issue a personal token.
2. Open **Cookie tools → Backup settings** and enter the server address and your personal access token. Click **Continue**, save the generated recovery code in your password manager, then confirm and save. For an existing account, choose **Use an existing recovery code** and paste the original code instead.
3. Open the target site in a regular window and click **Back up**. The extension encrypts the site's cookies across all paths, including shared parent-domain cookies and first-party partitions. The latest successful upload replaces that hostname's previous backup. Search and lifetime filters apply only to the editor list.
4. Click **Restore** on the same hostname to merge the backup into your current browser profile. Matching cookies are overwritten and expired entries are skipped. The popup reports how many cookies were restored, skipped or rejected by the browser.

Backup and restore run only when you click the corresponding button. After reinstalling, use the same recovery code, server and account to access your backups. A restored login still depends on the website accepting the session.

## Shortcuts

- Press `/` to search. Use ↑ and ↓ to move through results. Press Enter to edit.
- Press Ctrl+Enter or ⌘+Enter to save. Press Esc to cancel.
- Closing an edited form prompts you to discard changes. Closing the entire extension popup loses the draft.

## Clear site cookies

**Clear and reload** removes cookies across the registered domain, including subdomains and paths hidden by filters. This uses the `browsingData` permission.

**Also clear site storage** uses `scripting` to clear local storage for the current origin and session storage for this tab at that origin. It leaves extension storage untouched.

On shared devices, sign out first. Clearing local data may leave server sessions active.

## Compatibility

Tested on macOS with Edge 159 and Chrome for Testing 161. Use an HTTP or HTTPS page. Backup and restore require Chrome or Edge 132 or later and site access for the current host and its shared cookie domains. Browser policies and restricted pages may limit access. If controls are unavailable, check site permissions and reload the extension.

## Tests

Run `node --test tests/backup.test.mjs` with Node.js 22.7+ for backup scope and restore checks. In `backend/`, run `go test -race ./...` and `go vet ./...` for the storage, authentication and administration paths.

## Package the extension

From a clean checkout, run the following command to package the committed extension files. The manifest is at the root of the ZIP.

```sh
git archive --format=zip --output=CrumbSentry.zip HEAD manifest.json popup.html popup.js backup.js styles.css icons.svg icons LICENSE PRIVACY.md SECURITY.md
```

## License

[MIT](LICENSE) © 2026 tianguzhe.
