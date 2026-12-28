#!/usr/bin/env python3
"""Scripted stand-in for the Android companion, for exercising the watchapp in the emulator.

It speaks the AppMessage protocol from docs/PROTOCOL.md with canned data: no Hermes, no phone.

    pebble install --emulator basalt
    python3 tools/fake_phone.py basalt &      # run with pebble-tool's Python (needs libpebble2)
    python3 tools/fake_phone.py basalt headphones &   # as if headphones were connected to the phone
    python3 tools/fake_phone.py basalt alert &        # a reply from another session arrives 8 s in
    python3 tools/fake_phone.py basalt textalert &    # the same, a text reply with a short list
    python3 tools/fake_phone.py basalt quick=1 &      # Quick launch choice the phone app sends (TYPE_CONFIG)
    python3 tools/fake_phone.py basalt approve &      # a sent message makes Hermes ask before a command
    python3 tools/fake_phone.py basalt hermesapp &    # the phone has the Hermes app: offers Open on phone
    python3 tools/fake_phone.py basalt sessions=20 slow=5 &  # 20 sessions; the newest moves up after 5 s
    python3 tools/fake_phone.py basalt pet=DIR &      # pet home screen, animations from DIR (see below)
    python3 tools/fake_phone.py basalt pet=DIR petslow=1.5 &  # ...over a slow link
    pebble emu-button click select --emulator basalt
    pebble screenshot --emulator basalt

The pypkjs port is read from pebble-tool's state file in the active temporary directory.

pet=DIR turns the pet home screen on. DIR holds animations as the companion makes them, one folder
per watch kind (<box>-<bits>, from HELLO) with <state>.bin in each: the Android unit test
PetExportTest writes them (PET_SHEET=sheet.png PET_OUT=DIR ./gradlew testDebugUnitTest --tests
'*PetExportTest*'). The pet's state is read from /tmp/pet_state (a number 0-6) and sent when it
changes, so `echo 1 > /tmp/pet_state` makes it run. petslow=SECONDS waits that long before each
1000-byte piece, like a slow Bluetooth link (each pull is answered in full, as before the phone
stopped superseded transfers).
"""
import json
import math
import queue
import os
import sys
import tempfile
import threading
import time
import uuid

from libpebble2.communication import PebbleConnection
from libpebble2.communication.transports.websocket import WebsocketTransport
from libpebble2.services.appmessage import AppMessageService, ByteArray, CString, Uint8, Uint32

APP_UUID = uuid.UUID("094c587f-8bd7-4377-aa6b-ff55eb724b27")
KEYS = ["Cmd", "Type", "ProtoVersion", "TextBudget", "SessionId", "Title", "Flags", "Index", "Total",
        "MessageId", "Role", "Text", "State", "Detail", "Filter", "Route", "Time", "Data", "Offset", "Length"]
K = {name: 10000 + i for i, name in enumerate(KEYS)}
NAMES = {v: k for k, v in K.items()}

SESSIONS = [
    ("api_1", "Watch chat", 1 | 8),       # unread, working
    ("tg_1", "Index: groceries", 2),      # telegram
    ("cli_1", "Repo cleanup", 4),         # read-only
]
MESSAGES = [
    ("1", 0, "What's on my calendar this afternoon?", 0),
    ("2", 1, "You have a design review at 2pm and a dentist appointment at 4:30. "
             "Traffic to the dentist looks light, so leaving at 4:10 should be fine.", 0),
    ("3", 0, "Remind me at 4.", 0),
    ("4", 1, "Done. I'll remind you at 4:00pm to leave for the dentist.", 2),  # has audio
]
STREAMED = ("Noted. I'll keep an eye on the traffic and nudge you if you need to leave earlier "
            "than 4:10. Anything else for this afternoon?")
# Recent audio: (session id, message id, session title, preview, minutes ago, flags: 1 new, 2 telegram)
AUDIO = [
    ("tg_1", "41", "Index: groceries", "Here's the list read out: oat milk, eggs, coffee...", 3, 1 | 2),
    ("api_1", "4", "Watch chat", "Done. I'll remind you at 4:00pm to leave for the dentist.", 50, 0),
    ("cli_1", "17", "Repo cleanup", "Summary of the cleanup: 12 branches removed, 3 kept.", 60 * 26, 0),
]
# Watch speaker: a 4 second 440 Hz tone as 8 kHz signed 8-bit PCM. Reply "17" has no audio, to show the
# failure path.
TONE = bytes(int(100 * math.sin(2 * math.pi * 440 * i / 8000)) & 0xFF for i in range(8000 * 4))


def main(platform, headphones, alert, quick, approve=False, text_alert=False, pet_dir=None, many=0, slow=0, pet_slow=0.0,
         hermes_app=False):
    with open(os.path.join(tempfile.gettempdir(), "pb-emulator.json")) as state_file:
        state = json.load(state_file)[platform]
    port = next(iter(state.values()))["pypkjs"]["port"]
    pebble = PebbleConnection(WebsocketTransport(f"ws://localhost:{port}/"))
    pebble.connect()
    pebble.run_async()
    svc = AppMessageService(pebble)

    def send(fields):
        out = {}
        for name, value in fields.items():
            if isinstance(value, str):
                out[K[name]] = CString(value)
            elif isinstance(value, bytes):
                out[K[name]] = ByteArray(value)
            else:
                out[K[name]] = Uint32(value) if name in ("Time", "Offset", "Length") or (name == "Total" and fields.get("Type") == 16) else Uint8(value)
        svc.send_message(APP_UUID, out)
        time.sleep(0.25)

    def send_sessions(include_telegram):
        rows = [s for s in SESSIONS if include_telegram or not s[2] & 2]
        if many:
            rows = [(f"20261224_1130{i:02d}_abcdef", f"Session number {i + 1}", 0) for i in range(many)]
        if slow:
            send_rows(rows)  # what the phone had saved
            time.sleep(slow)
            rows = rows[-1:] + rows[:-1]
        send({"Type": 3, "State": 0, "Detail": "Connected"})
        send_rows(rows)

    def send_rows(rows):
        if takes_list.is_set():
            pages = [b""]
            for sid, title, flags in rows:
                row = bytes([flags, len(sid.encode()), len(title.encode())]) + sid.encode() + title.encode()
                if len(pages[-1]) + len(row) > 1000:
                    pages.append(b"")
                pages[-1] += row
            for i, data in enumerate(pages):
                send({"Type": 17, "Index": i, "Total": len(pages), "Data": data})
            return
        for i, (sid, title, flags) in enumerate(rows):
            send({"Type": 1, "Index": i, "Total": len(rows), "SessionId": sid, "Title": title, "Flags": flags})

    def send_messages(sid):
        for i, (mid, role, text, flags) in enumerate(MESSAGES):
            send({"Type": 2, "SessionId": sid, "Index": i, "Total": len(MESSAGES), "MessageId": mid,
                  "Role": role, "Flags": flags, "Text": text})

    def send_audio(include_telegram):
        rows = [a for a in AUDIO if include_telegram or not a[5] & 2]
        if not rows:
            send({"Type": 8, "Index": 0, "Total": 0})
        for i, (sid, mid, title, preview, ago, flags) in enumerate(rows):
            send({"Type": 8, "Index": i, "Total": len(rows), "SessionId": sid, "MessageId": mid, "Title": title,
                  "Text": preview, "Flags": flags, "Time": int(time.time()) - ago * 60})

    # Speaker streaming runs off the receive thread, so the watch's acks keep flowing while chunks go out.
    stream = {"id": None, "chunk": 1000, "sent": 0, "allowed": 0}
    jobs = queue.Queue()

    def streamer():
        while True:
            job = jobs.get()
            if job[0] == "start":
                _, mid, chunk = job
                # The emulator's serial link garbles packets of a few KB, so stay well under the watch's limit.
                stream.update(id=mid, chunk=min(chunk, 1000), sent=0, allowed=0)
                time.sleep(1.0)  # "decoding"
                if mid == "17":
                    send({"Type": 9, "MessageId": mid, "Length": 0, "State": 0,
                          "Detail": "No Hermes audio for this reply"})
                    stream["id"] = None
                else:
                    send({"Type": 9, "MessageId": mid, "Length": len(TONE), "State": 0, "Detail": "Hermes audio"})
            elif job[0] == "pull" and job[1] == stream["id"]:
                stream["allowed"] = max(stream["allowed"], min(job[2] + job[3], len(TONE)))
                while stream["id"] == job[1] and stream["sent"] < stream["allowed"]:
                    end = min(stream["sent"] + stream["chunk"], stream["allowed"])
                    send({"Type": 10, "MessageId": job[1], "Offset": stream["sent"], "Data": TONE[stream["sent"]:end]})
                    stream["sent"] = end
            elif job[0] == "stop" and job[1] in (stream["id"], ""):
                stream["id"] = None

    threading.Thread(target=streamer, daemon=True).start()

    answered = threading.Event()
    takes_list = threading.Event()  # the watch asked for SESSION_LIST pages in HELLO

    def run_turn(named):
        sid = named["SessionId"]
        send({"Type": 6, "SessionId": sid, "State": 2, "Detail": "Hermes is working"})
        time.sleep(1.5)
        if approve:
            answered.clear()
            send({"Type": 6, "SessionId": sid, "State": 2, "Detail": "Waiting for your OK"})
            send({"Type": 14, "SessionId": sid, "MessageId": "srq-1a2b3c4d5e6f", "Title": "Watch chat",
                  "Text": "Delete the old build output\nrm -rf build/ dist/", "Flags": 0b1011, "State": 0})
            answered.wait(60)
            send({"Type": 6, "SessionId": sid, "State": 2, "Detail": "Approved"})
        # The reply streams in a few words at a time, as the phone relays Hermes' deltas.
        words = STREAMED.split(" ")
        for n in range(3, len(words) + 3, 4):
            send({"Type": 12, "SessionId": sid, "Text": " ".join(words[:n])})
            time.sleep(0.5)
        send({"Type": 6, "SessionId": sid, "State": 3, "Detail": "Reply received"})
        send({"Type": 4, "SessionId": sid, "MessageId": "6", "Title": "Watch chat", "Text": STREAMED, "Flags": 0})
        MESSAGES.append((str(len(MESSAGES) + 1), 0, named.get("Text", ""), 0))
        MESSAGES.append((str(len(MESSAGES) + 1), 1, STREAMED, 0))
        send_messages(sid)

    pet = {"kind": None, "state": None}

    def pet_state():
        try:
            with open("/tmp/pet_state") as f:
                return int(f.read().strip() or 0) % 7
        except (OSError, ValueError):
            return 0

    def pet_watcher():
        while True:
            time.sleep(1)
            if pet["kind"] and pet_state() != pet["state"]:
                pet["state"] = pet_state()
                send({"Type": 15, "State": pet["state"], "Flags": 1, "Title": "rev1"})

    if pet_dir:
        threading.Thread(target=pet_watcher, daemon=True).start()

    def send_pet_animation(state):
        path = os.path.join(pet_dir, pet["kind"], f"{state}.bin")
        with open(path, "rb") as f:
            blob = f.read()
        for off in range(0, len(blob), 1000):
            time.sleep(pet_slow)  # petslow=SECONDS: a slow Bluetooth link
            send({"Type": 16, "Index": state, "Offset": off, "Total": len(blob), "Data": blob[off:off + 1000]})

    def on_message(tid, app, data):
        named = {NAMES.get(k, k): v for k, v in data.items()}
        print("watch ->", {k: v for k, v in named.items() if k != "Data"}, flush=True)
        cmd = named.get("Cmd")
        if cmd == 1:
            if named.get("Flags", 0) & 4:
                takes_list.set()
            send({"Type": 11, "State": 1 if headphones else 0})
            send({"Type": 13, "State": quick, "Flags": (1 if pet_dir else 0) | (2 if hermes_app else 0)})
            if pet_dir and named.get("Flags", 0) & 2:
                pet["kind"] = f'{named.get("Index")}-{named.get("Total")}'
                pet["state"] = pet_state()
                send({"Type": 15, "State": pet["state"], "Flags": 1, "Title": "rev1"})
            if alert:
                threading.Timer(8, lambda: send({
                    "Type": 4, "SessionId": "tg_1", "MessageId": "42", "Title": "Index: groceries",
                    "Text": "Oat milk is on offer at the corner shop until Sunday, so I've moved it to "
                            "the top of the list. Want me to add coffee too?", "Flags": 2})).start()
            if text_alert:
                threading.Timer(8, lambda: send({
                    "Type": 4, "SessionId": "tg_1", "MessageId": "43", "Title": "Index: groceries",
                    "Text": "Done, coffee is on the list.\n\u2022 Coffee beans\n\u2022 Oat milk\n\u2022 Eggs",
                    "Flags": 0})).start()
        if cmd == 1 or cmd == 2:
            send_sessions(True)
            if cmd == 1:
                send_audio(True)
        elif cmd == 11:
            send_audio(True)
        elif cmd == 12:
            item = next(a for a in AUDIO if a[1] == named["MessageId"])
            send({"Type": 4, "SessionId": item[0], "MessageId": item[1], "Title": item[2],
                  "Text": item[3] + " That's everything on the list for this week.", "Flags": 2 | 8})
        elif cmd == 3:
            send_messages(named["SessionId"])
        elif cmd == 18:
            send({"Type": 6, "SessionId": named["SessionId"], "State": 0, "Detail": "Ready on your phone"})
        elif cmd == 16:
            print("approval answer:", ["once", "session", "always", "deny"][named.get("State", 3)], flush=True)
            answered.set()
        elif cmd == 4:
            # Off the handler thread, so an approval answer can arrive meanwhile.
            threading.Thread(target=run_turn, args=(dict(named),), daemon=True).start()
        elif cmd in (6, 9):
            if named.get("Route") == 1:
                send({"Type": 5, "MessageId": named["MessageId"], "State": 1, "Detail": "Playing on phone speaker"})
            elif headphones:
                send({"Type": 5, "MessageId": named["MessageId"], "State": 1, "Detail": "Playing on headphones"})
            else:
                send({"Type": 5, "MessageId": named["MessageId"], "State": 3, "Detail": "No headphones"})
        elif cmd == 13:
            jobs.put(("start", named["MessageId"], named.get("TextBudget", 1000)))
        elif cmd == 14:
            jobs.put(("pull", named["MessageId"], named.get("Offset", 0), named.get("Length", 0)))
        elif cmd == 15:
            stream["id"] = None
            jobs.put(("stop", named.get("MessageId", "")))
        elif cmd == 17 and pet_dir and pet["kind"]:
            threading.Thread(target=send_pet_animation, args=(named.get("State", 0),), daemon=True).start()
        elif cmd in (7, 10):
            send({"Type": 5, "MessageId": "", "State": 2 if cmd == 7 else 0, "Detail": ""})

    svc.register_handler("appmessage", on_message)
    print("fake phone ready", flush=True)
    while True:
        time.sleep(1)


if __name__ == "__main__":
    flags = sys.argv[2:]
    quick = next((int(f.split("=")[1]) for f in flags if f.startswith("quick=")), 0)
    main(sys.argv[1] if len(sys.argv) > 1 else "basalt", "headphones" in flags, "alert" in flags, quick,
         "approve" in flags, "textalert" in flags, next((f.split("=", 1)[1] for f in flags if f.startswith("pet=")), None),
         *(next((int(f.split("=")[1]) for f in flags if f.startswith(name)), 0) for name in ("sessions=", "slow=")),
         pet_slow=float(next((f.split("=", 1)[1] for f in flags if f.startswith("petslow=")), 0)),
         hermes_app="hermesapp" in flags)
