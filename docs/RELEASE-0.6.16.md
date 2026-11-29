# Hermes for Index 0.1.11: restore Settings on Pebble Android 2.0.0

[Wristbound website and setup guide](https://andreasthinks.github.io/hermes-wristbound/)

Fixes **“no config handler registered”** in Hermes for Index Settings on Android. The Pebble phone app actively blocks timer globals, so merely checking whether a timer exists could still abort plugin startup in 0.1.10. The plugin now falls back to Pebble’s request limit when timers are unavailable, without changing sign-in or routing.

Update **Hermes for Index** in the Pebble Store. No watch app or Android companion update is needed for this fix. The release workflow rebuilds the otherwise unchanged Android companion as 0.6.16 (versionCode 22) because the release tag follows its version. Watch app 0.6.8 and voice plugin 0.2.0 are unchanged.

All 38 plugin tests pass, including the Android timer sandbox regression. The build passed scripted sign-in and routing tests, and the maintainer confirmed Settings opens on a Pixel 9a running Pebble 2.0.0 with the sideloaded candidate.
