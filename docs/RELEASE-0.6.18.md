# Canonical gateway compatibility: Android 0.6.18, Index 0.1.13

[Wristbound website and setup guide](https://andreasthinks.github.io/hermes-wristbound/)

Fixes new Index and Android sends through the current canonical Hermes Webapp gateway: new sessions use the accepted `gui` source, and canonical-capable sockets submit a unique `submission_id` required by admission handling. Unknown or terminal admission receipts are shown conservatively; clients do not retry an ambiguous send. Legacy sidecar sockets retain their prior parameter/ack behavior.

The maintainer's live Node-plugin probe succeeded through create → submit → resume → submit in one stored session and read back the exact two user prompts and two final replies, with no tool execution. This is server-probe evidence, not physical Index speech recognition or watch alert/audio acceptance.

Android companion 0.6.18 (versionCode 24) and Hermes for Index 0.1.13 are updated. Watch app 0.6.8, protocol v5 and voice plugin 0.2.0 are unchanged; no watch update is required. Automated tests passed on this candidate. Physical Index/device alert and audio checks remain unverified.