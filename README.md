# <img src="icons/crest-64.png" width="36" height="36" alt=""> CrumbSentry

[![Install on Microsoft Edge](docs/edge-addons.svg)](https://microsoftedge.microsoft.com/addons/detail/crumbsentry/fdcfnhdbaljboghladnkagimfaoegllg)

A local cookie editor for Microsoft Edge and Google Chrome. Open the popup to inspect, edit or clear cookies for the current site. No account, analytics or backend.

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

## Shortcuts

- Press `/` to search. Use ↑ and ↓ to move through results. Press Enter to edit.
- Press Ctrl+Enter or ⌘+Enter to save. Press Esc to cancel.
- Closing an edited form prompts you to discard changes. Closing the entire extension popup loses the draft.

## Clear site cookies

**Clear and reload** removes cookies across the registered domain, including subdomains and paths hidden by filters. This uses the `browsingData` permission.

**Also clear site storage** uses `scripting` to clear local storage for the current origin and session storage for this tab at that origin. It leaves extension storage untouched.

On shared devices, sign out first. Clearing local data may leave server sessions active.

## Compatibility

Tested on macOS with Edge 159 and Chrome for Testing 161. Use an HTTP or HTTPS page. Browser policies and restricted pages may limit access. If controls are unavailable, check site permissions and reload the extension.

## Package the extension

From a clean checkout, run the following command to package the committed extension files. The manifest is at the root of the ZIP.

```sh
git archive --format=zip --output=CrumbSentry.zip HEAD manifest.json popup.html popup.js styles.css icons.svg icons LICENSE PRIVACY.md SECURITY.md
```

## License

[MIT](LICENSE) © 2026 tianguzhe.
