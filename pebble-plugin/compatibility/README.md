# Hermes dashboard compatibility

The Index plugin signs in to the Hermes gateway's Webapp (port 9120), or the older `hermes dashboard` (port 9119), with a deployment session token. Since 0.1.12 it no longer offers password sign-in.

## Set up the session token

Stock Hermes supports a deployment session token alongside password and browser sign-in. Set `HERMES_DASHBOARD_SESSION_TOKEN` to a long random value, or to `file:<path>` naming a file that holds it, in `~/.hermes/.env` or the gateway's service environment. Then run `hermes gateway restart`. In the plugin's settings, paste the value into **Session token**. Updates leave this setting in place. The token does not expire and opens the whole dashboard, so keep it secret. To revoke it, change the value and restart the gateway. Leave `dashboard.session_token_auth.enabled` unset or `true`.

## Why not password sign-in

The plugin cannot do password sign-in on stock Hermes. The Pebble app's `fetch` always follows redirects, even with `redirect: 'manual'`, so the plugin never sees the cookie that ties the password to the native sign-in.

Plugin versions up to 0.1.11 used password sign-in with a server-side Hermes patch that made `/auth/native/authorize` answer without redirecting. Every Hermes update overwrote `hermes_cli/dashboard_auth/routes.py` and removed the patch, so sign-in broke after each update. The plugin no longer uses it and the patch has been removed from this repository; if you applied it, it goes away with your next Hermes update and nothing needs it. A sign-in saved by an older version keeps working until it expires; then sign in again with the session token.

The Android companion is not affected: it runs the native sign-in flow without following redirects, so password and browser sign-in work there on stock Hermes.
