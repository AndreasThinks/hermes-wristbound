# Play on headphones and Hermes on your watch face: Android 0.6.22 and Index 0.1.15

[Wristbound website and setup guide](https://andreasthinks.github.io/hermes-wristbound/)

When the phone has headphones connected as a reply arrives, its notification now offers **Play on headphones** first among the playback actions: Reply, Open in Wristbound, Play on headphones, Play on watch, Play on phone speaker. Without headphones the actions are unchanged. If the headphones are gone by the time it is pressed, nothing plays out loud: the reply opens on the watch to pick another route. A notification already showing keeps the actions it was posted with.

Hermes for Index 0.1.15 can show on any watch face or app that uses Pebble plugins, such as Pebble's Dashboard: whether Hermes is idle, working or waiting on you, how many chats are unread, the start of the latest reply, and what it wants you to approve. It also adds **Approve** (once only), **Deny** and **Continue last chat**, which Dashboard offers as buttons. If the watch has not been given an approval to show yet, the first press only brings it up and a second press answers it. Plugins cannot push, so readings refresh every one to two minutes. Setup and limits are in the [Index plugin README](../pebble-plugin/README.md#on-your-watch-face).

The Android companion (0.6.22, versionCode 27 → 28) and the Index plugin (0.1.14 → 0.1.15) change, and can be updated separately. Watch 0.6.11 and voice plugin 0.2.0 are unchanged; protocol v6 is unchanged.

Android and plugin tests pass, and the new readings and buttons were tried in the Pebble emulator against a simulated Hermes. Not yet verified on physical hardware.
