# Hermes dashboard compatibility

Password sign-in requires the non-redirecting native PKCE handshake. The Pebble runtime can follow authorize redirects and lose the broker cookie. The compatibility patch returns a single broker cookie in a non-redirecting response and refuses to fall back to a browser session for native-only sign-in. The one-time code exchange and existing rate limiting remain in place.

[Download the server-side patch](hermes-native-password.patch). It applies cleanly to Hermes `main` at `7e0c21cc20e6498b69ad5e9b7efd98c895cd4b20` (2026-12-11). The first version, for checkout `10f7fa7d87a3de770da8b0f5910743cb1c77058d`, no longer applies after Hermes changed `/auth/password-login` in November 2026. This is not bundled into the plugin or represented as an upstream Hermes release. If your dashboard already supports the handshake, no patch is needed. Otherwise, in an isolated copy of a compatible Hermes source tree, run `git apply --check /path/to/hermes-native-password.patch` before applying it. If the check fails, do not force it. Test, then deploy through your normal dashboard rollout. Serve the authenticated dashboard over private HTTPS.

## After updating Hermes

Updating or reinstalling Hermes replaces `hermes_cli/dashboard_auth/routes.py`, which removes the patch. The plugin then reports “This dashboard does not support Pebble password sign-in.” Reapply the patch after each Hermes update, then restart the dashboard. To check a running dashboard, this request should answer `{"native_password":true}` rather than redirect to `/login`:

```bash
curl -s "https://<your-dashboard>/auth/native/authorize?code_challenge=x&code_challenge_method=S256&redirect_uri=http%3A%2F%2F127.0.0.1%2Fwristbound&provider=<provider>&response_mode=json"
```
