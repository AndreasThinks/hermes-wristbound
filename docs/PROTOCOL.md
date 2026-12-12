# Watch ↔ phone protocol (v6)

Pebble AppMessages between the watchapp (`watch/src/c/protocol.h`) and the Android companion (`android/.../pebble/Protocol.kt`). The phone holds all Hermes state and credentials; the watch holds only what is on screen.

## Keys

Keys are numbered by the Pebble SDK from the order of `messageKeys` in `watch/package.json`, starting at 10000. Reordering that list breaks the protocol; a unit test checks the two sides agree.

| Key | Id | Type |
|-----|----|------|
| Cmd | 10000 | uint8, watch → phone |
| Type | 10001 | uint8, phone → watch |
| ProtoVersion | 10002 | uint8 |
| TextBudget | 10003 | uint16, bytes the watch keeps per message |
| SessionId | 10004 | cstring |
| Title | 10005 | cstring (≤ 47 bytes) |
| Flags | 10006 | uint8 |
| Index | 10007 | uint8 |
| Total | 10008 | uint8 (uint32 in PET_DATA) |
| MessageId | 10009 | cstring |
| Role | 10010 | uint8: 0 user, 1 assistant, 2 tool, 3 system |
| Text | 10011 | cstring (UTF-8, ≤ TextBudget − 1 bytes) |
| State | 10012 | uint8 |
| Detail | 10013 | cstring (≤ 63 bytes), human-readable status |
| Filter | 10014 | unused since v5: the phone owns the Telegram filter. The key keeps its slot. |
| Route | 10015 | uint8: 0 headphones only, 1 the phone's own speaker |
| Time | 10016 | uint32, seconds since the epoch |
| Data | 10017 | byte array, audio samples |
| Offset | 10018 | uint32, byte offset into a clip |
| Length | 10019 | uint32, byte count |

## Watch → phone (`Cmd`)

| Cmd | Name | Fields |
|-----|------|--------|
| 1 | HELLO | TextBudget, ProtoVersion, State (the watch's saved Quick launch), Flags (1: answers approvals; 2: can show the pet; neither sent by aplite), SessionId (last open, optional). With flag 2 also Index (pet box in pixels, before 2x drawing), Total (bits per pixel: 4 colour, 1 black and white), Length (most bytes one animation may use). |
| 2 | LIST_SESSIONS | |
| 3 | OPEN_SESSION | SessionId |
| 4 | SEND | SessionId, Text |
| 5 | NEW_SESSION | Text (first message) |
| 6 | PLAY | SessionId, MessageId, Route |
| 7 | PAUSE | |
| 8 | RESUME | Route |
| 9 | REPLAY | SessionId, MessageId, Route |
| 10 | STOP | |
| 11 | LIST_AUDIO | Asks for the Recent audio list, refreshed from Hermes. |
| 12 | OPEN_REPLY | SessionId, MessageId. Asks for one reply's full text; answered with REPLY flagged *requested*. |
| 13 | PLAY_WATCH | SessionId, MessageId, TextBudget (largest Data chunk the watch takes). Play this reply on the watch's own speaker; answered with AUDIO_START. Sending it again replays from the start. |
| 14 | AUDIO_PULL | MessageId, Offset, Length. The phone may send the clip up to Offset + Length. |
| 15 | AUDIO_STOP | MessageId. Stop sending this clip. |
| 16 | APPROVE | SessionId, MessageId (the request id), State (0 allow once, 1 allow for the session, 2 always allow, 3 deny). The answer to an APPROVAL. |
| 17 | PET_PULL | State (pet state). Asks for that state's animation; answered with PET_DATA chunks. |

## Phone → watch (`Type`)

| Type | Name | Fields |
|------|------|--------|
| 1 | SESSION | Index, Total, SessionId, Title, Flags. Total 0 means an empty list. |
| 2 | MESSAGE | SessionId, Index, Total, MessageId, Role, Flags, Text. Oldest first, as the conversation reads. A watch that keeps fewer rows than Total keeps the newest. Pages overwrite rows in place and the last page trims the rest, so a reload never empties the screen. |
| 3 | STATUS | State (0 ok, 1 offline, 2 stale, 3 not configured, 4 auth error, 5 error), Detail |
| 4 | REPLY | SessionId, MessageId, Title, Text, Flags. A new final reply; the watch vibrates. If that session's conversation is on screen it simply shows there; otherwise a banner with the start of the reply covers the lower part of the screen, and Select opens the conversation at that reply (aplite opens the conversation directly). With flag 8 (*requested*) it answers OPEN_REPLY instead: no vibration, and it only fills in the card already showing that message. With flag 16 (*open*) the user pressed Open in Wristbound on the phone notification: no vibration and no banner, the conversation opens at that reply and the app stays open. |
| 5 | PLAYBACK | MessageId, State (0 idle, 1 playing, 2 paused, 3 needs speaker, 4 error, 5 done), Detail |
| 6 | SUBMIT | SessionId, State (1 queued, 2 working, 3 completed, 4 failed, 5 uncertain, 6 read-only, 7 cancelled), Detail |
| 7 | SESSION_OPENED | SessionId, Title, Flags. Sent after NEW_SESSION created a session. |
| 8 | AUDIO | Index, Total, SessionId, MessageId, Title (session), Text (preview, ≤ 63 bytes), Flags (1 new, 2 Telegram), Time. One Recent audio row, newest first. Total 0 means an empty list. |
| 9 | AUDIO_START | MessageId, Length (bytes; 0 means it cannot play, with the reason in Detail), State (format: 0 = 8 kHz 8-bit signed mono PCM), Detail (label, such as "Hermes audio"). |
| 10 | AUDIO_DATA | MessageId, Offset, Data. One chunk, in order. |
| 11 | AUDIO_ROUTE | State (1 = headphones connected to the phone). Sent after HELLO and whenever headphones connect or disconnect; the watch offers *Play on headphones* only while it is 1. |
| 12 | STREAM | SessionId, Text. The reply so far while Hermes writes it, at most every 0.7 s. The watch shows it in the open conversation only while that session's SUBMIT is queued or working; the history reload after the turn replaces it. A new segment (Hermes wrote some text, used a tool, then wrote more) replaces the text before it. |
| 13 | CONFIG | State (Quick launch: 0 home, 1 dictate a new session, 2 recent audio, 3 play latest audio, 4 last session), Flags (1: show the Hermes pet as the home screen). Watch options are set in the companion app. Sent after HELLO once the phone has a choice saved, and when it changes; the watch stores it. A phone with nothing saved adopts the watch's value from HELLO. |
| 14 | APPROVAL | SessionId, MessageId (Hermes' request id), Title (session), Text (what Hermes wants to do, ≤ 480 bytes), Flags (the answers offered, as bits 1 << choice; deny is always offered), State (0 open, 1 closed: answered elsewhere, timed out, or the turn ended). Sent only to a watch whose HELLO set Flags 1; otherwise the phone posts a notification with the answers as actions. |
| 15 | PET | State (pet state), Flags (1: a pet is available), Title (revision tag of the pet's sprite sheet; the watch drops cached animations when it changes). Sent after HELLO to a watch that set HELLO flag 2, and whenever the state, the pet or its availability changes. |
| 16 | PET_DATA | Index (pet state), Offset, Total (whole animation size in bytes), Data. One chunk of an animation, in order, answering PET_PULL. |
| 17 | FACE | Watch face only (see below): State (chats with unread replies), Flags (1 a question waits, 2 audio, 4 failed, 8 fresh), Title (session), Text (≤ 160 bytes). |

Session flags: 1 unread, 2 Telegram origin, 4 Hermes refused to continue it (for example a Kanban worker transcript), 8 Hermes is working. Message flags: 1 truncated (rest on phone), 2 Hermes generated audio for this reply, 4 pending, 8 requested (REPLY only), 16 open (REPLY only).

## Rules

- One message in flight each way. The watch queues commands and retries a failed send three times; a SEND the phone refused is reported as failed, and one that timed out as uncertain, never as sent. Because a retry can repeat a command whose acknowledgement was lost, the phone ignores an identical SEND or NEW_SESSION received within 15 seconds.
- The phone answers every command asynchronously: it acknowledges the AppMessage at once and sends results as separate messages, so a slow Hermes call never times out the watch.
- Lists are sent as numbered pages. Index 0 resets the session and audio lists on the watch; message pages overwrite in place (see MESSAGE). Aplite keeps 8 sessions, 3 audio items and 8 messages; other watches 20, 15 and 12. Pages for a session the user has left are ignored.
- A transport acknowledgement means only that the phone has the command. Whether Hermes ran it arrives later as SUBMIT states. *Uncertain* means the phone lost the stream after Hermes may have accepted the turn; it is not resent.
- Recent audio lists assistant replies that carry audio Hermes generated (its text-to-speech output), from the 12 most recently active visible sessions, the last 60 transcript rows of each, newest 15 overall (aplite keeps the first 3). The phone keeps a bounded copy (30 items) so the list shows at once, offline and after a restart; HELLO sends that copy, LIST_AUDIO sends it and then a refreshed one. Items are new until opened on the watch. The user's own recordings never appear, nor do Telegram's automatic voice replies, which Hermes does not keep.
- A watch and phone on different protocol versions show "Update watch or phone app".
- PLAY names one exact message id. With Route 0 and no headphones (they went between the menu and the press) the phone answers PLAYBACK state 3 instead of switching to the loudspeaker. Route 1 plays from the phone's built-in speaker even while headphones are connected. RESUME and REPLAY carry the route of the last PLAY; a missing Route counts as 0. The watch offers PLAY only for a message flagged HAS_AUDIO; a PLAY for a reply without Hermes audio is answered with PLAYBACK state 4 and nothing is read aloud.
- Watch speaker (emery, flint and gabbro only). The phone decodes the reply's own Hermes audio, mixes it to mono, resamples it to 8 kHz 8-bit and caps it at 2 minutes (960 KB), so the watch never decodes anything. Flow control is pull based: the watch asks with AUDIO_PULL for as much as its ring buffer has room for (48 KB, about 6 s; 16 KB on flint), and the phone never sends past the last pull. The watch buffers before it starts, by an amount set from the link rate it measures, and goes back to buffering if the link falls behind. The phone keeps the last two converted clips, so Replay does not download again. A reply without Hermes audio is answered with Length 0 and a reason; nothing ever falls back to the phone's speaker.

## Pet home screen (v6)

Opt-in from the companion (*Watch → Home screen → Show my Hermes pet*). When it is on and Hermes has a pet, the watch's home screen shows the pet animating in its current state instead of the menu; with no pet, or on aplite, the menu stays. Buttons: Up continues the last session, Select starts a new session (or reopens a pending approval), Down opens Sessions, hold Down opens Recent audio, hold Select asks for the pet again.

Pet states: 0 idle, 1 run, 2 review, 3 waiting, 4 wave, 5 jump, 6 failed. Hermes does not send a pet state, so the phone derives it like Hermes' own clients (failed > jump > wave > waiting > run > review > busy > idle) from the turns it runs, approvals, replies it records and `sessions.changed` on the change listener socket it already holds. No new polling: the sprite sheet is fetched with the gateway's `pet.info` once per revision (and again on `pet.changed`).

The phone converts each state's row of the sheet to the watch's box and bits, and caches the result. An animation blob is:

```
[version=1][w][h][frames][colours][palette: colours × GColor8 byte][frame offsets: frames × u16 LE][RLE data]
```

Each RLE byte is `(run − 1) << 4 | index`, index 0 transparent, rows left to right, top to bottom. The watch draws it straight into the framebuffer at 2x. If a blob would pass the watch's Length, the phone uses fewer colours (15, 8, 4), then fewer frames, then a smaller box. The watch keeps the current and idle animations and drops the rest when memory is short; it animates for 30 s after a change, then rests on one frame and stirs every 8 s.

## Watch face (Little world)

`watchface/` is a separate Pebble app (a watch face, UUID `5be1235e-41d9-40e2-8697-d5f9b32c4f34`) that shows the pet in a small pixel landscape. It uses the same message keys and a small part of this protocol; the companion tells the two apps apart by UUID and keeps separate state for each.

- Face → phone: HELLO with Flags 2 and the pet's Index, Total and Length as above, and TextBudget as the largest PET_DATA chunk its inbox takes; PET_PULL as above. Nothing else: a face has no buttons to send commands with. It sends HELLO when it starts and again when the phone reconnects.
- Phone → face: PET and PET_DATA as for the watchapp (frames are made for the face's own box: 28 on 144 × 168 screens, 30 on Round, 40 on Time 2, 46 on Round 2), and FACE.
- FACE carries what the face shows besides the pet: the unread count (sessions the watchapp's list would mark unread) and one piece of news. A question Hermes is waiting on outranks the latest reply. *Fresh* (flag 8) means it just happened, and the face delivers a reply as a letter into the mailbox, then shows it as a note for 8 s; the snapshot sent after HELLO is never fresh. With private previews on, a reply's text is "New reply". The face keeps the last FACE across restarts.
- The phone sends FACE after HELLO, when an alert is delivered, when a turn fails, when an approval opens or closes, and after each check for replies if anything changed. These follow the alerts the phone already makes; with background checking off, the face hears only what turns started from the watch produce.
- The face animates the pet for about 3 s after each PET state change and after a wrist flick (one jump first), then rests on one frame. It never vibrates: Pebble's own notification from the phone already did.
