# Play on headphones: Android 0.6.22

[Wristbound website and setup guide](https://andreasthinks.github.io/hermes-wristbound/)

When the phone has headphones connected as a reply arrives, its notification now offers **Play on headphones** first among the playback actions: Reply, Open in Wristbound, Play on headphones, Play on watch, Play on phone speaker. Without headphones the actions are unchanged. If the headphones are gone by the time it is pressed, nothing plays out loud: the reply opens on the watch to pick another route. A notification already showing keeps the actions it was posted with.

Only the Android companion changes (0.6.22, versionCode 27 → 28). Watch 0.6.11, Index 0.1.14 and voice plugin 0.2.0 are unchanged; protocol v6 is unchanged.

Android unit tests and CI pass. Not yet verified on physical hardware.
