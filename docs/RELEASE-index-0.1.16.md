# Longer watch-face replies: Hermes for Index 0.1.16

[Wristbound website and setup guide](https://andreasthinks.github.io/hermes-wristbound/)

The `hermes/watch` reply data now includes up to 400 characters, cut at a word, instead of 100. This gives watch faces such as Terminal Dogma more reply text to fill their screens. Faces and Dashboard tiles still choose how much fits; Terminal Dogma's larger display buffer is a separate watch-face update.

## Components and updating

- **Hermes for Index 0.1.16**: update from the existing [Pebble Store listing](https://apps.repebble.com/77caeb14dc3f4d3c8367ab82).
- Android companion **0.6.23** (versionCode **29**), Wristbound watchapp **0.6.12**, and voice plugin **0.2.0** are unchanged. No companion, Wristbound watchapp or server update is required for this change. Existing endpoint and token remain usable.
- Approval previews remain capped at 160 characters. No transport, refresh interval or protocol change.

This Index-only release uses tag `index-v0.1.16`; the aggregate release workflow still attaches all component artifacts. Unchanged components do not need reinstalling.

## Verification boundary

All 48 Index unit tests passed locally. Publication requires exact-head CI, including PBW build and execution in the Pebble plugin host against a scripted Hermes. The release workflow repeats the plugin tests and host check against the distributed PBW. These fixtures are not physical-watch acceptance: the longer reply still needs checking on a compatible watch face after updating.
