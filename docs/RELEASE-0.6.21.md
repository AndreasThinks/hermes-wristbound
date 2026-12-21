# Play on watch: Android 0.6.21 and watch 0.6.11

[Wristbound website and setup guide](https://andreasthinks.github.io/hermes-wristbound/)

The reply notification's **Play audio** action is now **Play on watch**. Before, it only played the reply on the phone's headphones and did nothing visible without them. Now it opens Wristbound on the watch at that reply and plays it there: on the watch's own speaker on Pebble Time 2, Pebble 2 Duo and gabbro watches, otherwise on the phone's headphones, with the status shown on the watch. If the watchapp cannot be started, the phone falls back to headphones. **Play on phone speaker** is unchanged. Notification actions are now Reply, Open in Wristbound, Play on watch and Play on phone speaker.

Update both Android and the watch: Android 0.6.21 (versionCode 27) sends the new REPLY flag 32 (*play*); watch 0.6.11 acts on it. An older watch ignores the flag and only opens the conversation. Protocol v6 is unchanged. Index 0.1.14 and voice plugin 0.2.0 are unchanged.

The watch builds for every platform and Android unit tests and CI pass. Not yet verified on physical hardware.
