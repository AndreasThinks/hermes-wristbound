# Little world

A Pebble watch face where your Hermes pet lives in a small pixel landscape. The sky follows the time of day, the time floats in it, a letter drops into the mailbox when Hermes replies, and a question from Hermes goes up on a wooden sign. The pet rests on a still frame and animates only when Hermes' state changes or you flick your wrist.

| Morning | Day | Night | A reply | A question |
|---|---|---|---|---|
| ![](../docs/screenshots/little-world/basalt-morning.png) | ![](../docs/screenshots/little-world/basalt-day.png) | ![](../docs/screenshots/little-world/basalt-night.png) | ![](../docs/screenshots/little-world/basalt-reply.png) | ![](../docs/screenshots/little-world/basalt-question.png) |

| Time 2 | Round | Round 2 | Pebble 2 |
|---|---|---|---|
| ![](../docs/screenshots/little-world/emery-reply.png) | ![](../docs/screenshots/little-world/chalk.png) | ![](../docs/screenshots/little-world/gabbro.png) | ![](../docs/screenshots/little-world/diorite.png) |

*Emulator screenshots with a stand-in pet drawn for testing; on your watch it is your own Hermes pet.*

## What it shows

- **The time and date**, in big pixel digits with an outline, so they read on any sky. While a note is up the time steps down to one line above it.
- **The sky** by the hour: morning, day, dusk and a starry night with a moon. Black-and-white watches always get the night sky.
- **Your pet**, standing on the grass, in Hermes' state: thinking, running a tool, waiting on you, waving after a reply, failed. It needs the Wristbound companion and a Hermes pet; without one the landscape is empty.
- **The mailbox**: the flag is up and the box shows a number while chats have unread replies.
- **A reply** flies in as a letter, then shows as a note (REPLY, AUDIO or FAILED, the session, and up to three lines) for 8 seconds.
- **A question** Hermes is waiting on goes up on a wooden sign and stays until it is answered. Answer it from Pebble's notification or in the Wristbound watch app (set Wristbound as a Quick Launch app to get there with one long press).
- **A rain cloud** over the pet while something has failed.
- **NO PHONE** in place of the date while the phone is out of reach.
- **Flick your wrist**: the pet jumps, then shows what it is doing for a few seconds, and the latest note comes out again.

A face cannot use the buttons, so replying, playing audio and approving stay in the watch app. The face never vibrates: Pebble's own notification from the phone already did.

## Battery

The face redraws once a minute for the time. The pet animates for about three seconds after a change or a flick, then rests on one frame. The phone pushes changes; the face never polls. It runs on every Pebble except the original Pebble and Steel (aplite).

## Build and try it

```bash
pebble build
pebble install --emulator basalt build/watchface.pbw
python3 tools/fake_phone.py basalt PETS &     # pebble-tool's Python; PETS from PetExportTest
echo 4 > /tmp/pet_state                       # the pet waves
echo '{"unread": 2, "flags": 8, "title": "Garden", "text": "Frost tonight."}' > /tmp/face_news.json
pebble emu-tap --emulator basalt              # a wrist flick
```

See `tools/fake_phone.py` for the details, and [the protocol](../docs/PROTOCOL.md#watch-face-little-world) for what the companion sends.
