# Pet home polish: Android 0.6.20 and watch 0.6.10

[Wristbound website and setup guide](https://andreasthinks.github.io/hermes-wristbound/)

Pet home now skips the splash when enabled and a Hermes pet is available. Android preserves black inside the pet, uses a dark-grey outer rim for visibility, and improves colour quantisation with saturation adjustment and perceptual palette matching. Near-grey shading stays grey rather than acquiring coloured specks.

Update both Android and the watch for the complete change: Android 0.6.20 (versionCode 26) supplies the improved colours; watch 0.6.10 supplies the splash behaviour. Protocol v6 is unchanged, so the previous Android 0.6.19/watch 0.6.9 pair remains protocol-compatible. Index 0.1.14 and voice plugin 0.2.0 are unchanged.

Android regression tests and exact-head CI passed before publication. The PR reports fixture-driven basalt/chalk emulator checks; the maintainer has not independently verified these changes on physical hardware. A brief empty pet area can still appear at launch while the phone transfers animation frames; frames are not persisted on the watch.