# CrumbSentry Privacy Policy

Last updated December 21, 2026

This policy covers the CrumbSentry browser extension for Microsoft Edge and Google Chrome.

## Information handled

When you open the popup, CrumbSentry uses the active page URL to identify the website and request cookies that match that page. It processes cookie names, values, domains, paths, expiration dates and flags. Cookie values may contain authentication information. The extension requests access to HTTP and HTTPS websites so it can work on sites you choose, including cookies shared with a parent domain. It has no background worker or automatic content scripts. The popup also processes text you enter, including search terms and pasted JSON.

## Use and retention

CrumbSentry uses this information locally to show, filter, edit, import, delete and report on cookies. The popup holds cookie data in memory while open. Cookies you create or change remain in the browser until they expire or are removed.

Export creates a local JSON file of cookie names and attributes, excluding values. The file remains until you delete it. Keep it private because it can identify the site you visited.

## Optional backup and restore

When you click **Back up**, CrumbSentry reads the current site's cookies across paths, including cookie values and any shared parent-domain cookies and first-party partitions. It encrypts the snapshot locally and sends the encrypted snapshot to the HTTPS server you configured. The server receives an opaque identifier for the site and keeps the latest snapshot for that identifier. When you click **Restore**, the extension retrieves and decrypts the snapshot locally and merges its cookies into the current browser profile.

The extension stores the server address, access token and derived backup keys in local extension storage. The access token is sent to your server for authentication. The server associates each encrypted backup with the account identified by that token. Keep the recovery code yourself so you can decrypt backups after reinstalling. Uninstalling the extension removes local configuration. Snapshots on your server are retained according to how you manage that server.

## Clearing data

After confirmation, the extension requests cookie removal for the current site's registered domain, including subdomains. If you select the storage option, it also clears local storage for the current origin and session storage for that origin in this tab. It does not read those storage values or clear extension storage. Clearing data cannot be undone.

## Sharing

CrumbSentry has no analytics, advertising, tracking or developer-operated data service. Backup requests go to the server you configure and are triggered by the backup and restore buttons. Your browser continues to send applicable cookies to websites during normal browsing, including when a page reloads. Websites may recreate cookies or storage after clearing.

CrumbSentry uses user data only to provide the features described here and complies with the Chrome Web Store User Data Policy, including its Limited Use requirements.

## Your choices

You can review and remove cookies in the popup or browser settings, restrict site access in the browser's extension settings, or uninstall the extension. Removing the extension does not delete website cookies or exported files.

## Contact

For general privacy questions, contact [tianguzhe](https://github.com/tianguzhe) through the [project issue tracker](https://github.com/tianguzhe/crumb-sentry/issues). Issues are public. Never include cookies, personal information or private URLs. See the [security policy](SECURITY.md) for sensitive reports.
