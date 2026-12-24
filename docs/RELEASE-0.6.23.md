# Instant session list: Android 0.6.23 and watch 0.6.12

[Wristbound website and setup guide](https://andreasthinks.github.io/hermes-wristbound/)

The watch now keeps its last session list and shows it as soon as Wristbound opens, before the phone answers. When something has changed, the new list replaces it in one step and the highlight stays on the session you were on. Before, sessions arrived one at a time, and opening the app and then Sessions could mix two copies of the list.

Sessions are always listed by most recent activity. Pinned sessions no longer go to the top. The phone also keeps its saved list current from its background checks.

Update both Android and the watch: Android 0.6.23 (versionCode 29) and watch 0.6.12. The first open after updating still fetches the list once. Either part works with the previous version of the other, without the instant list. Pebble Classic and Steel (aplite) still load sessions one by one, with the ordering fixes. Protocol v6 gains an optional message and stays v6. Index 0.1.15 and voice plugin 0.2.0 are unchanged.

The watch builds for every platform, Android unit tests pass, and the list was tried in the Pebble emulator with a simulated phone. Not yet verified on physical hardware.
