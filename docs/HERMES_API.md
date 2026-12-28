# Hermes API findings

These notes come from reading the Hermes Agent source (upstream `main`, October 2026) and the Hermes-Relay Android client, which talks to Hermes the way the desktop app does. They have **not** yet been checked against a running Hermes; the device test plan in [TESTING.md](TESTING.md) covers that.

## Which Hermes surface, and why

Hermes has two network surfaces:

- The **API server** (`hermes gateway` with `API_SERVER_ENABLED=true`, port 8642, `Authorization: Bearer $API_SERVER_KEY`). It is OpenAI-compatible and has REST session routes, but it refuses turns in sessions another surface owns (`409 permission_denied` for Telegram, CLI, desktop and other sessions), and it does not serve audio files.
- The **Webapp** of the gateway (`hermes webapp`, port 9120). It replaces `hermes dashboard` (port 9119), which is deprecated and due for removal; both serve the same routes and sign-in, and these notes call either one the dashboard. The companion's sign-in, sessions, turns and audio, and the Index plugin's, were run against the Webapp of Hermes d9f99b0 on 2026-12-28. This is what the desktop app, Hermes Mobile and Hermes-Relay use. Its gateway WebSocket (`/api/ws`) drives the same `tui_gateway` JSON-RPC the terminal UI uses, which can resume and continue any stored session, and it serves Hermes' audio. Hermes' own API docs point here: "to work on a chat from another surface, attach through the gateway WebSocket (a `prompt.submit` on the shared session)".

The first Wristbound slice used the API server, which is why Telegram sessions were read-only and Hermes audio was out of reach. The companion now uses the dashboard only, so both work. The API server is no longer needed.

## Authentication

`GET /api/status` (public) reports `auth_required` and `auth_flows`. The dashboard is in one of two modes:

- **Gated** (any non-loopback bind, including a tailnet `dashboard.public_url`). Sign-in goes through providers listed at `GET /api/auth/providers`. Native apps use the RFC 8252 flow, which Wristbound implements as the desktop and Hermes-Relay do:
  1. `GET /auth/native/authorize?code_challenge=…&code_challenge_method=S256&redirect_uri=http://127.0.0.1:<port>/callback&state=…&provider=…`
  2. The user signs in. For password providers (`dashboard.basic_auth`) the companion posts `POST /auth/password-login` itself, carrying the cookie step 1 set, and reads the code out of the returned `next` URL; no browser is involved. For OAuth providers the system browser runs the sign-in and redirects to a one-shot listener on the phone's loopback interface.
  3. `POST /auth/native/token {code, code_verifier}` returns `access_token`, `refresh_token`, `expires_at`.
  4. REST calls send `Authorization: Bearer <access_token>`. Before expiry, or after a 401, the companion rotates with `POST /auth/native/refresh`. Refreshes are serialised, because Hermes revokes a session whose refresh token is replayed. A 401 from refresh means sign-in is needed again.
- **Loopback** (no sign-in page). Every `/api/*` route takes the dashboard session token in `X-Hermes-Session-Token`. The desktop app fixes it with `HERMES_DASHBOARD_SESSION_TOKEN`; otherwise it changes on every restart.
- **Deployment session token** (gated mode too). Since Hermes 2edfd0d (October 2026) a gated dashboard also accepts `X-Hermes-Session-Token` when `HERMES_DASHBOARD_SESSION_TOKEN` is set, alongside its sign-in providers. The Index plugin signs in this way only: Pebble's `fetch` always follows redirects, so it cannot run the password flow above on stock Hermes.

The gateway socket authenticates on the upgrade: in gated mode with a single-use ticket from `POST /api/auth/ws-ticket` (30 s TTL, `?ticket=`), in loopback mode with `?token=<session token>`.

Credentials are stored encrypted with an Android Keystore key and never sent to the watch.

## Surface used

| Need | Route | Notes |
|------|-------|-------|
| List sessions with origin | `GET /api/sessions?order=recent&limit=N` | `{"sessions":[...]}`. Rows carry `id`, `source` (`telegram`, `cli`, `gui`, `webui`, ...), `title`, `preview`, `last_active`, `archived`, `is_active`. Telegram sessions are included. |
| Read recent history | `GET /api/sessions/{id}/messages?order=latest&limit=N&inline_images=false` | `{"messages":[...]}`; rows carry integer `id`, `role`, `content`, `tool_calls`, `tool_name`, `timestamp`. Includes compression ancestors, matching what the desktop shows. |
| Open the gateway | `GET /api/ws` (WebSocket) | Newline-delimited JSON-RPC 2.0. The server sends `gateway.ready` first; clients send `gateway.ping` every 15 s. Events arrive as `{"method":"event","params":{"type","session_id","payload"}}`. |
| Attach to a stored session | `session.resume {session_id, omit_messages: true}` | Send only these two parameters: the canonical gateway's params models forbid unknown fields (`inline_images` is rejected). Returns a runtime `session_id` for this socket, and `running` if a turn is live. Works for Telegram-origin sessions. Joins an already-live session rather than forking it. Refusals: `4007` not found, `4130` too long, `4132` Kanban worker transcript. |
| Start a session | `session.create {source: "gui"}` | The canonical gateway accepts only `cli`, `tui`, `gui`, `acp`, `tool` or `oneshot`; older clients sent `webui`. Returns the runtime `session_id` and the `stored_session_id`. The stored row is written on the first prompt. |
| Send a turn | `prompt.submit {session_id, text, queued: true, submission_id}` | When `gateway.ready`'s payload has `session_authority: true` (the canonical gateway), each submit carries a fresh unique `submission_id` for admission handling; older sockets get no `submission_id`. The ack `status` is `started` or `streaming` (running), `queued` (a turn is already running there), or `unknown`/`terminal`, which both clients report as uncertain and never resend. `queued: true` waits behind a running turn; without it Hermes' default is to redirect it. |
| Turn events | `message.start`, `message.delta`, `tool.start`, `tool.complete`, `message.complete` | `message.complete` carries `text` and `status` (`complete`, `error`, `interrupted`). Approval, clarification and secret prompts arrive as server requests (`approval.request`, ...). The watch says "Needs an answer on desktop"; it cannot answer them. |
| Hermes-generated audio | `GET /api/files/stream?path=<server path>` | Streams the file a `MEDIA:<path>` tag names (the text-to-speech tool writes them under `~/.hermes/cache/audio/`). Audio extensions only. The desktop and Hermes-Relay use the same managed-files routes. See the audio contract below. |

## Audio contract

What a client can and cannot get, from the Hermes source:

- **Text-to-speech tool output** (the agent calls `text_to_speech`). The tool writes the file under `~/.hermes/cache/audio/` and returns `MEDIA:<path>` in its tool result, which is stored in the transcript; the agent usually repeats the tag in its reply. This is the original audio, and the companion fetches it with `/api/files/stream`.
- **Voice replies to Index captures** come from the [wristbound-voice Hermes plugin](../hermes-plugin/README.md), not from Hermes core. The Index plugin arms one prompt with `POST /api/plugins/wristbound-voice/arm` (scoped to the chat when it sends to a known one, and cancelled with `DELETE /arms/{id}` if the send fails before Hermes accepts it); the plugin's hooks speak that turn's reply with Hermes' own TTS after the transcript is saved. The companion merges `GET /api/plugins/wristbound-voice/sessions/{id}/replies` onto the transcript by row id (`audio_attachments` when `ready`, a pending flag while it is being made) and fetches clips from `/api/plugins/wristbound-voice/clips/{id}`. Without the plugin (404) history loads as before, text only.
- **Telegram's own automatic voice replies** (`/voice`) are sent to the chat and then deleted by Hermes, so no client can fetch them.
- **`/api/audio/speak`** synthesises the reply text again (the desktop's read-aloud). It is new speech, not audio Hermes sent, so Wristbound does not use it: only a reply with its own retained attachment or `MEDIA:` audio offers Play, and a text reply is never read aloud.

How the companion decides which audio belongs to which reply (`SessionMapper.replies`):

- Voice-reply attachments from the plugin are taken only from their owning final assistant row. They are never moved to a sibling reply or read from a user/tool row. Split parts play in order; watch speaker playback remains capped at two minutes.
- For legacy MEDIA audio, a turn runs from a user row to the next. Audio counts only from assistant rows and `text_to_speech` results in that turn, not from user rows or other tools.
- Incoming user recordings (a Telegram voice note, a Ringbearer capture) are cached in the same `cache/audio` folder as generated speech, and a user row names them as `[The user sent a voice message: <path>]` or a transcription note. Any file a user row names is excluded, even if the agent later refers to it, and so is any file named as Hermes names inbound media (`audio_<12 hex>`).
- A media-only assistant row joins the answer before it in the same turn, which is how audio that arrives after the text is matched.

## Alerts

One policy decides every reply alert, whether the reply came from a turn sent on the watch, from background polling, or from recovery after a dropped socket. Settings: replies on or off, scope (all eligible sessions or only the open one), Telegram text alerts (off by default), and Telegram audio alerts (on by default: a Telegram reply that carries Hermes audio alerts even with Telegram text alerts off). Each reply alerts at most once. Its text, its audio, and successful delivery are recorded separately, so audio that turns up later either alerts once (when the text did not alert) or silently refreshes the alert already shown. Nothing plays until Play is pressed.

Deciding and delivering are separate. An alert counts as delivered when the open watchapp acknowledges the reply card, or a phone notification is posted. A watch that does not acknowledge is treated as closed and the phone notification is used instead; if neither works (notifications blocked), the decision is rolled back and retried on the next poll, up to five times.

Polling keeps a checkpoint per session, persisted on the phone. The first poll ever only records a baseline, so history from before sign-in never alerts. A session's checkpoint moves only after its history was fetched and processed; a failed fetch, or a turn still running from the watch, leaves it for the next poll. After a restart, polling picks up from the saved checkpoints.

## Native notification transport

With the watchapp closed, Wristbound posts Android MessagingStyle notifications with the conversation title and Hermes sender. Pebble's notification forwarding renders native PebbleOS notifications over the watchface/other app. No watch background UI or protocol change is required. Content removes MEDIA paths/placeholder clutter; private previews redact both conversation title and message. Immutable, explicitly addressed broadcast actions carry session/reply IDs and unique URI identity, and set `showsUserInterface=false` so Pebble can offer them without allowing phone UI actions. Generic watch action completion means the PendingIntent was sent, not that audio started.

`replies_silent_v1` uses default importance with no sound/vibration, preventing heads-up by default. It leaves the legacy channel untouched and carries an existing blocked reply channel forward. Android retains user choices after channel creation. Android-required background monitoring and silent shade records remain. Enable Wristbound forwarding in Pebble; forwarding filters and watch vibration settings can suppress silent-channel alerts, so physical acceptance is required. Existing open-watch ACK delivery and native fallback are exclusive; a lost ACK can still produce an at-least-once fallback. Same notification identity and `onlyAlertOnce` preserve late updates without a requested second buzz; device behavior must be verified.

Source validation: [action filtering](https://github.com/coredevices/mobileapp/blob/master/libpebble3/src/androidMain/kotlin/io/rebble/libpebblecommon/notification/LibPebbleNotificationAction.kt) and [title/text/color extraction](https://github.com/coredevices/mobileapp/blob/master/libpebble3/src/androidMain/kotlin/io/rebble/libpebblecommon/notification/processor/BasicNotificationProcessor.kt). These establish transport support, not device sound/rendering results.

## Telegram replies

*On the watch → Messaging chats* can be set to *Read only* (default *Read and reply*) to keep messaging sessions (Telegram, Discord, Slack…) read-only from the watch. They stay listed, readable and playable. The phone refuses a send into one (or into a session it cannot identify) with "Reply in Telegram" or "Reply in the chat app", and the watch does not open the reply screen there. Nothing changes on the Hermes side.

## Turn safety

A turn is submitted at most once. The companion marks the prompt as sent as soon as `prompt.submit` is handed to the socket. If the socket fails after that, it never resends; it recovers by looking:

1. The transcript, bounded to this prompt. Before submitting, the companion records the session's newest row id. Only a user row written after that boundary counts (the row id Hermes acks as `user_row_id`, when the ack arrived, or else the first later user row with the same text), and the answer must sit between that row and the next user row. An older identical prompt, or a later turn's answer, never counts. If the boundary could not be read, the transcript is not used as evidence.
2. Re-attaching: a new socket and `session.resume` join the live session if the turn is still running (Hermes keeps a detached turn running while it is producing output), and the rest of the turn streams in.
3. Otherwise the watch shows *uncertain* with a short reason.

A drop before the prompt left the phone is reported as a plain failure, since nothing was sent.

When a turn in a Telegram session finishes, the reply is stored in that session like any other turn. It is not posted back into the Telegram chat; the desktop app behaves the same way.

## Remaining limits

**Push delivery.** Hermes broadcasts `sessions.changed` on the gateway socket to every connected client whenever any session's rows change (Telegram, cron, the desktop; `tui_gateway/change_watcher.py`, at most one every 2 s). The companion keeps one idle listener socket open for it in the foreground service (`ChangeListener`): no `client.capabilities`, so no approvals are routed to it; no `gateway.ping` heartbeat, which the server answers but does not require; and an OkHttp ping only every 5 minutes. Each change, after a 2.5 s debounce, runs one check of `GET /api/sessions`; while the watchapp is closed and no watch turn is running, these checks are at least 20 s apart (the last change of a burst still gets its check), so a busy Hermes does not mean a check every few seconds. The alarm checks are the fallback: every 15 minutes while the listener is live (each one also pings the listener and reopens it if it does not answer), and at the chosen interval (30 s to 5 min, 30 s with the watchapp open) whenever it is down. Behind `tailscale serve` the dashboard binds loopback and uvicorn sends no WebSocket pings; on a non-loopback bind it pings every `dashboard.ws_ping_interval` seconds (default 20), and raising that saves battery. Replies to turns sent from the watch arrive live over their own socket.

**Server prompts.** Hermes asks its clients questions as JSON-RPC requests from the server (`{"id": "srq-…", "method": "approval", "params": {...}}`), answered with a response frame carrying the same id. It sends them only to connections that called `client.capabilities {server_requests: true}`; with no such client attached it gives up at once, so the phone always advertises. For a turn the phone runs:

- `approval` (params `command`, already redacted, `description`, `choices` from `once`, `session`, `always`, `deny`) goes to the watch, or to a phone notification with the answers as actions. The answer is `{"result": {"choice": "<name>"}}`.
- Anything else (`clarify`, `sudo`, `secret`, vault and window prompts) is declined with error code 4404, which tells Hermes this client does not show the session: the desktop or terminal UI can still answer, and Hermes only gives up once every attached client declined. The watch says the turn needs an answer on the desktop.
- `request.cancel` (an event, payload `id`) means the question was settled elsewhere or timed out; the watch card and notification go away.
- After a dropped socket, `session.resume` returns questions still waiting as `open_requests`, and the phone offers them again.

The Index plugin has no socket open when Hermes asks, so it looks approvals up instead: `session.active_list {}` gives each live session a `status` (`idle`, `starting`, `working`, `waiting`), `session.resume` on a waiting one returns its open `prompts`, and `approval.respond {session_id, execution_generation, prompt_id, choice}` answers one (with `include`, the job numbers, when the prompt lists `jobs`). This is the canonical gateway's form (`session_authority: true`); the plugin does not try it on an older one, where a resume would take the session over from its client.

Approvals in turns the phone does not run (started on the desktop or in Telegram) are answered where they started.

**Unread state.** List rows do not carry a per-client unread flag, so the phone keeps its own "seen up to" timestamp per session.

## Security notes

- Keep the Webapp on loopback and publish it to the tailnet with Tailscale Serve, as Hermes recommends: `tailscale serve --bg 9120`. Setting `webapp.public_url` to that address turns on the sign-in gate.
- The companion refuses cleartext HTTP except to `*.ts.net` MagicDNS names, where WireGuard already encrypts the link.
- The browser sign-in listener binds only `127.0.0.1`, accepts one redirect, and checks the `state` it sent. The PKCE verifier never leaves the phone.
