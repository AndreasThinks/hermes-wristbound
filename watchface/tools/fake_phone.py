#!/usr/bin/env python3
"""Scripted stand-in for the Android companion, for trying the Little world face in the emulator.

    pebble install --emulator basalt build/watchface.pbw
    python3 tools/fake_phone.py basalt PETS &   # run with pebble-tool's Python (needs libpebble2)
    echo 1 > /tmp/pet_state                     # the pet runs (0-6, see docs/PROTOCOL.md)
    echo '{"unread": 2, "flags": 8, "title": "Garden", "text": "Frost tonight."}' > /tmp/face_news.json
    pebble emu-tap --emulator basalt            # a wrist flick
    pebble screenshot --emulator basalt

PETS holds animations as the companion makes them, one folder per watch kind (<box>-<bits>, from
HELLO) with <state>.bin in each: the Android unit test PetExportTest writes them
(PET_SHEET=sheet.png PET_OUT=PETS ./gradlew testDebugUnitTest --tests '*PetExportTest*').
Whenever /tmp/pet_state or /tmp/face_news.json changes, the face is told (PET, FACE). FACE flags:
1 a question waits, 2 audio, 4 failed, 8 fresh (the letter flies in).
"""
import json
import os
import sys
import tempfile
import threading
import time
import uuid

from libpebble2.communication import PebbleConnection
from libpebble2.communication.transports.websocket import WebsocketTransport
from libpebble2.services.appmessage import AppMessageService, ByteArray, CString, Uint8, Uint32

FACE_UUID = uuid.UUID("5be1235e-41d9-40e2-8697-d5f9b32c4f34")
KEYS = ["Cmd", "Type", "ProtoVersion", "TextBudget", "SessionId", "Title", "Flags", "Index", "Total",
        "MessageId", "Role", "Text", "State", "Detail", "Filter", "Route", "Time", "Data", "Offset", "Length"]
K = {name: 10000 + i for i, name in enumerate(KEYS)}
NAMES = {v: k for k, v in K.items()}


def read(path, default):
    try:
        with open(path) as f:
            return f.read()
    except OSError:
        return default


def main(platform, pets):
    with open(os.path.join(tempfile.gettempdir(), "pb-emulator.json")) as state_file:
        state = json.load(state_file)[platform]
    port = next(iter(state.values()))["pypkjs"]["port"]
    pebble = PebbleConnection(WebsocketTransport(f"ws://localhost:{port}/"))
    pebble.connect()
    pebble.run_async()
    svc = AppMessageService(pebble)
    lock = threading.Lock()
    face = {"kind": None, "budget": 900, "pet": None, "news": None}

    def send(fields):
        out = {}
        for name, value in fields.items():
            if isinstance(value, bytes):
                out[K[name]] = ByteArray(value)
            elif isinstance(value, str):
                out[K[name]] = CString(value)
            elif name in ("Offset", "Time") or (name == "Total" and fields.get("Type") == 16):
                out[K[name]] = Uint32(value)
            else:
                out[K[name]] = Uint8(value)
        with lock:
            svc.send_message(FACE_UUID, out)
            time.sleep(0.15)

    def pet_state():
        return int(read("/tmp/pet_state", "0").strip() or 0)

    def news():
        n = json.loads(read("/tmp/face_news.json", "{}") or "{}")
        return {"Type": 17, "State": n.get("unread", 0), "Flags": n.get("flags", 0),
                "Title": n.get("title", ""), "Text": n.get("text", "")}

    def watcher():
        while True:
            time.sleep(0.5)
            if not face["kind"]:
                continue
            p = pet_state()
            if p != face["pet"]:
                face["pet"] = p
                send({"Type": 15, "State": p, "Flags": 1, "Title": "rev1"})
            n = read("/tmp/face_news.json", "")
            if n != face["news"]:
                face["news"] = n
                send(news())

    def send_animation(st):
        with open(os.path.join(pets, face["kind"], f"{st}.bin"), "rb") as f:
            blob = f.read()
        step = face["budget"]
        for off in range(0, len(blob), step):
            send({"Type": 16, "Index": st, "Offset": off, "Total": len(blob), "Data": blob[off:off + step]})

    def on_message(tid, app, data):
        if app != FACE_UUID:
            return
        named = {NAMES.get(k, k): v for k, v in data.items()}
        cmd = named.get("Cmd")
        print("face:", named, flush=True)
        if cmd == 1:
            face["kind"] = f'{named.get("Index")}-{named.get("Total")}'
            face["budget"] = named.get("TextBudget", 900)
            face["pet"] = pet_state()
            face["news"] = read("/tmp/face_news.json", "")
            n = news()
            n["Flags"] &= ~8  # a snapshot, not news
            threading.Thread(target=lambda: (send({"Type": 15, "State": face["pet"], "Flags": 1, "Title": "rev1"}), send(n)), daemon=True).start()
        elif cmd == 17:
            threading.Thread(target=send_animation, args=(named.get("State", 0),), daemon=True).start()

    svc.register_handler("appmessage", on_message)
    threading.Thread(target=watcher, daemon=True).start()
    print("fake phone ready", flush=True)
    while True:
        time.sleep(1)


if __name__ == "__main__":
    main(sys.argv[1], sys.argv[2])
