# Hermes Wristbound: Index plugin

[Wristbound website and setup guide](https://andreasthinks.github.io/hermes-wristbound/)

*One of the three parts of [Hermes Wristbound](../README.md). Listed in the Pebble Store as **Hermes for Index**, and shown in Index as **Hermes**. Experimental.*

A [Pebble plugin](https://developer.repebble.com/guides/plugins/preview/) that makes Hermes an
**agent destination**. Index and any plugin-aware watchface or app can then send to Hermes without the
Wristbound watch app, the companion APK or Telegram. It sits beside the watch app; it does not replace it. Add the
[voice plugin](../hermes-plugin/README.md) and the watch app, and the answer to what you say to Index comes back as a spoken reply you play from the wrist.

It runs as JavaScript inside the Pebble phone app (Android and iOS) and talks to the same Hermes
address as the companion ([docs/HERMES_API.md](../docs/HERMES_API.md)).

## Set up

1. Install [Hermes for Index (Experimental)](https://apps.repebble.com/77caeb14dc3f4d3c8367ab82) in the Pebble phone app. You do not need the Wristbound watchapp or companion APK.
2. On your Hermes host, set a deployment session token: set `HERMES_DASHBOARD_SESSION_TOKEN` to a long random value (or `file:<path>`) in `~/.hermes/.env` (or the gateway's service environment), then run `hermes gateway restart`. This works on stock Hermes, alongside password or browser sign-in, and survives Hermes updates.
3. Open **Apps → Plugins → Hermes → Settings**. Enter the HTTPS address of your Hermes gateway's Webapp (port 9120), not the API port, such as a private Tailscale address reachable from your phone; the [install guide](../docs/INSTALL.md#2-make-your-hermes-reachable-securely) shows how to set it up. An older `hermes dashboard` address still works until Hermes removes it. Paste the session token.
4. Sign in and choose a **Destination**.
5. Choose how you address it. In the Pebble app's Index settings, under **Ring Button**, open **Hold & Talk**, tap **Other agents** and pick Hermes: everything you hold and say then goes to Hermes, with no “Tell Hermes” needed ([Pebble's steps](https://help.repebble.com/en/articles/15900461-index-01-faq-and-tips)). If you leave Index's own agent there, start with “Tell Hermes …”. Open Hermes to see the reply. The send receipt confirms acceptance, not completion.

**The plugin signs in with the dashboard session token only.** The Pebble app's `fetch` always follows redirects, so the plugin cannot complete password sign-in on stock Hermes, and the old server patch that made it possible was lost on every Hermes update, so it has been removed. The token does not expire and opens the whole dashboard: keep it secret, and change the value and restart the gateway to revoke it. Leave `dashboard.session_token_auth.enabled` unset or `true`. Background is in the [dashboard compatibility notes](compatibility/README.md). Do not expose a loopback-only dashboard to the internet.

## Choose where Index sends

| Destination | What an ordinary capture does |
| --- | --- |
| **Most recently active Hermes conversation** | Checks the dashboard on every send and follows the latest eligible chat, including chats you use on desktop. If nothing qualifies, ask explicitly for a new session. |
| **Continue my Index conversation** | Starts a conversation on your first capture and sticks with it. An explicit fresh send changes the saved chat only after Hermes accepts the prompt. |
| **A new Hermes session** | Starts a separate conversation for every capture. Existing installations keep their saved choice. |
| **A named chat in Settings** | Sends to that chat until you change the setting. |

To start fresh from Index, lead with **“New Hermes session, then …”** and say your message. The plugin removes the command before sending if the transcript preserves it. You can change the phrase under **Phrase that starts a new session** in Settings, for example to “Fresh start” if Index transcribes that more reliably; punctuation between its words and a following “then” are optional, case does not matter, and clearing the box restores the default. Mentioning a new session later in the message does not switch chats. You can also name a chat for a one-off send; using Latest can then follow that chat if it becomes the most recently active. Latest skips archived, hidden and automation chats, and respects **Don't send into Telegram and other messaging chats**.

## Reply with voice

Turn on **Reply with voice** in Settings and Hermes answers each message you dictate with a voice reply, like `/voice`, which Wristbound alerts with Play. Other messages in the same chat stay text, and a voice request sent to a named chat applies only there. If the message is not sent, the voice request is withdrawn. This needs the [wristbound-voice Hermes plugin](../hermes-plugin/README.md) on your Hermes; without it the plugin sends the message as text and the receipt says “No voice reply”. The message is always sent once, with the normal `prompt.submit`, so it still queues behind a busy chat.

If Ringbearer or another webhook handles the same gesture, use only one delivery route for an actionable request. A connection loss or a Hermes that stops answering after submission can leave delivery uncertain. Check Hermes before repeating; the plugin does not automatically resend. Where the plugin host has timers (the emulator does), a send gives up after about 10 seconds without Hermes' ready signal, or 15 seconds on any step before the message leaves, and says *not sent*; once the message has left it waits up to 20 seconds for Hermes to confirm, then says to check Hermes. The Pebble phone app's host has no timers, so there a stalled send ends at the host's own limit of about 20 seconds.

## When a message does not arrive

Turn on **Debug log** at the bottom of the plugin's Settings, use Index as usual, and come back after one goes missing. The log is off by default and covers messages sent from then on.

| What the log shows | What happened |
| --- | --- |
| No entry at that time | Index never passed the message to Hermes. Set **Hold & Talk** to Hermes, or start with “Tell Hermes”, and check the transcript in the Index feed |
| **NOT SENT** | The plugin stopped before handing the message over. The reason is underneath, such as Hermes being unreachable or the sign-in having expired. It is safe to send again |
| **May have arrived** | The connection was lost, or the Pebble app ended the run, after the message was handed over. Check Hermes before sending again |
| **Accepted by Hermes** | Hermes has it. Look at the chat or session named in the steps |

It keeps the last 30 messages on the phone: times, length, the chat's ID, each step and any error, which can include Hermes' own error text. It does not record what you said, chat titles, your address or your token. **Copy** puts it on the clipboard to share; turning the log off deletes it.

## On your watch face

On Pebble Time 2, [Terminal Dogma](https://andreasthinks.github.io/terminal-dogma/#hermes) shows agent activity, a reply preview and pending requests. After signing in here, enable **Hermes agent** in the face, grant `ReadHermes` and choose **Shake to show → Hermes status**. The face is read-only and uses up to 100 bytes of the plugin’s longer reply. [Watchface guide](https://github.com/AndreasThinks/terminal-dogma/blob/main/docs/GUIDE.md#hermes-optional)

Any watch face or app that shows plugin data, such as Pebble's Dashboard or a face like Pinion, can show Hermes. Pick these where the face lets you choose its data:

| Reading | What it shows |
| --- | --- |
| `hermes/watch` → `state` | **Idle**, **Working**, or **Waiting** (on you: an approval or a question) |
| `hermes/watch` → `unread` | Chats with something you have not read, by Hermes' own read marks. Scheduled jobs are left out |
| `hermes/watch` → `reply` | The start of the latest reply, up to 400 characters (cut at a word) |
| `hermes/approvals` → `command` | What Hermes wants to do, one entry per pending approval, oldest first |

![Hermes in Pebble's Dashboard app (readings, then buttons) and in the Complication Face demo](../docs/screenshots/index-watch-data.png)

Plugins cannot push, so these are as fresh as the last refresh: the plugin suggests every 2 minutes for `hermes/watch` and every minute for `hermes/approvals`, and an action below refreshes them at once. Hermes gives up on an approval after 5 minutes by default, so a shorter wait on the face would mostly cost battery. The Pebble app may ask you once to let the face read your replies.

### Quick actions

| Action | What it does |
| --- | --- |
| **Approve** | Approves the pending action once, never for the session or always |
| **Deny** | Denies it |
| **Continue last chat** | Tells the most recently active chat “Continue.”, whatever your Destination. A second press within 15 seconds is ignored |

None of them needs typing, so Dashboard offers each as a button. A button cannot say which approval it means, so Approve and Deny only answer one the watch has already been given through `hermes/approvals`. If it has not, the first press only brings it up, and a second press answers it. Put the `command` reading on the same screen so you can see what you are approving. Tapping an approval's own tile answers exactly that one; the default tap is Deny. The Pebble app asks before it lets a face answer approvals, and Index asks you to confirm every Approve.

## Integration details

`send_to_agent` accepts a message and optional `chat_id`: a visible session ID, title, unique title fragment, or `new`. `read_latest_reply` reads a reply as text. `approve` and `deny` accept an optional `instanceId` from `hermes/approvals`; `continue_last_chat` accepts an optional `message`. The plugin exposes `agent/chats`, `agent/configured`, `hermes/status`, `hermes/watch` and `hermes/approvals` sources. The last two need the plugin's `ReadHermes` permission of their caller, and `approve` and `deny` need `AnswerApprovals`.

Sign-in requires HTTPS. The plugin keeps the session token in Pebble secure storage and sends it as `X-Hermes-Session-Token`; the gateway socket uses a single-use ticket from `/api/auth/ws-ticket`. On the current canonical Hermes gateway, new sessions use the `gui` source and each `prompt.submit` carries a unique `submission_id`. It does not recover browser cookies as bearer credentials.

## Build and test

```bash
node --test test/*.test.js                       # unit tests (fake fetch and gateway)
pebble build                                     # -> build/pebble-plugin.pbw (SDK 4.44+, pebble-tool 5.1+)
NO_PROXY='*' "$(dirname "$(readlink -f "$(which pebble)")")/python" tools/emulator_e2e.py build/pebble-plugin.pbw
```

`tools/emulator_e2e.py` loads the pbw into pypkjs' plugin host and runs it against a scripted Hermes
dashboard over HTTPS and WebSocket. It verifies sign-in, session routing, sources, approvals, and reply readback against a fixture. This is not a test of speech recognition on a physical Index.

To try it on a phone, sideload `build/pebble-plugin.pbw` in a plugin-capable Pebble app, open
**Apps → Plugins → Hermes**, sign in, then set Index's **Hold & Talk** to Hermes or ask Index to "tell Hermes …".

## Known limits

- **No answer in the receipt.** A plugin runs only per request (about 20 s, with no timers), so it
  cannot wait for a turn. `read_latest_reply` reads the answer later.
- **No push.** A plugin cannot wake itself when Hermes replies, so it is not a replacement for the
  companion's alerts. Push for plugins is listed under Pebble's "Future" plans.
- **Approvals.** The plugin finds out about one at the next refresh, not when Hermes asks, and an
  unanswered approval expires (5 minutes by default). Answering needs a Hermes with the canonical
  gateway; on an older one Approve and Deny say so, and the rest keeps working. Questions, passwords
  and other prompts still need Hermes itself.
- **Unread count.** It follows the read marks Hermes keeps, so a chat you have never opened in a
  client that sets them, such as one you only use in Telegram, does not count. Reading a reply on the
  watch does not mark it read.
- **No audio here.** Plugins cannot play audio on the phone; voice replies play through Wristbound.
- **Device coverage.** Sign-in (with the earlier password flow), direct delivery, fresh sessions and continuation were tested on an Android Pixel and Index with a compatible Hermes server. Speech transcription was imperfect. Latest mode was verified in the fixture, not on physical hardware. iOS is unverified.
