# Wristbound 0.6.19

[Wristbound website and setup guide](https://andreasthinks.github.io/hermes-wristbound/)

Adds an optional live Hermes pet home screen on the watch. When enabled in the Android companion's Watch settings, Wristbound requests pet state and animation data from Hermes and renders the pet; it is off by default. This update also includes the Index token-only source cleanup from PR #51.

The read-only `pet.info` server contract was exercised against the live backend: the response included enabled state, slug, state rows, frames by row, a base64 spritesheet and revision; a request with the known revision returned `spritesheetUnchanged: true` and omitted the image. This verifies the server response contract only. Physical phone-side decoding, Bluetooth transfer, settings interaction and on-watch pet rendering have not been verified and remain pending.

Android companion 0.6.19 (versionCode 25) and Hermes for Index 0.1.14 are updated. Watch app 0.6.9 and Android companion 0.6.19 both use protocol v6 and must be updated together; pet home is opt-in and disabled by default. Voice plugin 0.2.0 is unchanged. Store listings and public release assets have not been published by this metadata preparation.
