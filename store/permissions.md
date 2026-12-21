# CrumbSentry 0.1.9 submission notes

## Single purpose

Inspect and manage cookies for the website open in the active tab.

## Permission justifications

### cookies

The popup lists cookies that match the current page. Users can search, add, edit, import and delete cookies. The optional JSON report contains names and attributes only. When the user clicks Back up, cookie values and attributes for the current site are encrypted locally and sent to the user's configured server. Restore decrypts and merges them locally.

### Host permissions (http://*/* and https://*/*)

Users can open the editor on any HTTP or HTTPS site. The cookies API checks host access for the cookies themselves, including parent-domain cookies shared with the current host and cookies without the Secure flag. The extension uses the active page to scope cookie reads and writes. The HTTPS permission also lets the popup contact the user-configured server when the user clicks Back up or Restore. It has no background worker or automatic content scripts.

### browsingData

After the user confirms Clear site cookies, the extension calls browsingData.removeCookies with the current origin. The browser clears cookies across the registered domain, including subdomains and paths outside the visible list. The extension does not request removal of history, downloads or passwords.

### scripting

Only when the user checks Also clear site storage and confirms, the extension runs a bundled function in the current tab's main frame. It checks the page URL and origin, then clears localStorage and sessionStorage without reading their contents.

## Remote code

None. All executable code is bundled in the extension.

## Before submitting

Use the [public privacy policy](https://github.com/tianguzhe/crumb-sentry/blob/main/PRIVACY.md) in the store dashboard. Verify the publisher contact on the listing. Disclose how the extension handles the current URL and cookies, including potential authentication information and optional encrypted transfer to a user-configured server. Check the dashboard answers against the packaged version.
