# Hermes dashboard compatibility

The Index plugin signs in to the Hermes dashboard with a deployment session token. Since 0.1.12 it no longer offers password sign-in.

## Set up the session token

Stock Hermes supports a deployment session token alongside password and browser sign-in. Set `HERMES_DASHBOARD_SESSION_TOKEN` to a long random value, or to `file:<path>` naming a file that holds it, in the dashboard's service environment or `~/.hermes/.env`. Then restart the dashboard. In the plugin's settings, choose **Dashboard session token** and paste the value. Updates leave this setting in place. The token does not expire and opens the whole dashboard, so keep it secret. To revoke it, change the value and restart the dashboard. Leave `dashboard.session_token_auth.enabled` unset or `true`.

## Why not password sign-in

The plugin cannot do password sign-in on stock Hermes. The Pebble app's `fetch` always follows redirects, even with `redirect: 'manual'`, so the plugin never sees the cookie that ties the password to the native sign-in.

Earlier plugin versions used password sign-in with a server-side patch, [hermes-native-password.patch](hermes-native-password.patch), which made `/auth/native/authorize` answer without redirecting. Every Hermes update overwrote `hermes_cli/dashboard_auth/routes.py` and removed the patch, so sign-in broke after each update. The current plugin does not use the patch. It is kept here for reference only: it was last rebased onto Hermes `main` at `7e0c21cc20e6498b69ad5e9b7efd98c895cd4b20` (2026-12-11) and is not maintained. If you applied it, you can drop it when you next update Hermes.

The Android companion is not affected: it runs the native sign-in flow without following redirects, so password and browser sign-in work there on stock Hermes.
