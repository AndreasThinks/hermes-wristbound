# Open chats in Hermes: Android 0.6.24, watch 0.6.13 and Index 0.1.17

[Wristbound website and setup guide](https://andreasthinks.github.io/hermes-wristbound/)

- **Chats open in the official Hermes app.** Tap a reply or approval notification on the phone, or a row under *Recent alerts*, and that chat opens in Hermes. Without the Hermes app, they open Wristbound as before.
- **Open on phone, from the watch.** Hold Select in a conversation and pick *Open on phone*. An alert appears on the phone; tap it to open the chat in Hermes. The option shows only when the Hermes app is installed.
- **New Hermes address.** Hermes is retiring `hermes dashboard` (port 9119) in favour of its gateway on port 9120, the address the Hermes app uses. Wristbound and the Index plugin work with both. The [setup guide](https://github.com/AndreasThinks/hermes-wristbound/blob/main/docs/INSTALL.md#2-make-your-hermes-reachable-securely) now uses 9120 and explains how to move. Nothing breaks if you stay on 9119 for now.
- **Original Pebble and Pebble Steel:** holding Select in a conversation could crash the app for lack of memory. Fixed; the session list there now holds 6 sessions instead of 8.

Update Android (0.6.24, versionCode 30) and the watch (0.6.13) for *Open on phone*. The Index plugin (0.1.17) only changes its setup text. Protocol stays v6, so either side works with the previous version of the other. Voice plugin 0.2.0 is unchanged.

Opening chats from phone notifications was checked on a phone. Port 9120 was tested against a running Hermes with password and session-token sign-in, but not with browser sign-in or over a real Tailscale connection. *Open on phone* was tried in the Pebble emulator with a simulated phone, not yet on a real watch.
