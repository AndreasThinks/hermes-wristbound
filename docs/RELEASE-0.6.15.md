# Hermes Wristbound v0.6.15: Index plugin settings work again on the phone

[Wristbound website and setup guide](https://andreasthinks.github.io/hermes-wristbound/)

Index plugin 0.1.10. The Android companion is rebuilt as 0.6.15 (versionCode 21) with no changes, because the release tag follows its version. The watch app (0.6.8) and the voice plugin (0.2.0) are unchanged.

## Index plugin 0.1.10

- **Fixes "no config handler registered" in Settings, and sends from Index failing.** Since 0.1.8, the plugin used `setTimeout` for its send timeouts. The Pebble phone app's plugin host has no timers, so the script stopped before registering any handler: Settings showed *no config handler registered* as soon as it opened, and Index could not send. The plugin now uses timers only where the host provides them. On the phone, a stalled send ends at the host's own limit of about 20 seconds, as it did before 0.1.8.
- A new test loads the plugin in a context without timers, like the phone's, and checks that the action, source and settings handlers all register.

## Install

- Update Hermes for Index from the Pebble Store, then open its Settings and sign in.

## Verification and limits

- Index plugin: 37 tests pass. The new test fails on 0.1.9 and passes on 0.1.10.
- The emulator check still runs with timers, because the emulator's host has them, so it would not have caught this. Not yet confirmed on the phone.
