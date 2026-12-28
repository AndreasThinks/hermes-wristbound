#pragma once

// Watch <-> Android AppMessage protocol. Keep in sync with
// android/app/src/main/java/dev/wristbound/companion/pebble/Protocol.kt and docs/PROTOCOL.md.

#define PROTO_VERSION 6

// Watch -> phone commands (MESSAGE_KEY_Cmd)
typedef enum {
  CMD_HELLO = 1,         // TextBudget, ProtoVersion, State (Quick launch), Flags (HELLO_FLAG_*), SessionId (last selected, optional);
                         // with HELLO_FLAG_PET also Index (pet frame size), Total (bits per pixel), Length (largest animation, bytes)
  CMD_LIST_SESSIONS = 2,
  CMD_OPEN_SESSION = 3,  // SessionId
  CMD_SEND = 4,          // SessionId, Text
  CMD_NEW_SESSION = 5,   // Text (first message)
  CMD_PLAY = 6,          // SessionId, MessageId, Route
  CMD_PAUSE = 7,
  CMD_RESUME = 8,        // Route
  CMD_REPLAY = 9,        // SessionId, MessageId, Route
  CMD_STOP = 10,
  CMD_LIST_AUDIO = 11,
  CMD_OPEN_REPLY = 12,   // SessionId, MessageId; answered with a REPLY flagged REQUESTED
  CMD_PLAY_WATCH = 13,   // SessionId, MessageId, TextBudget (largest PCM chunk the inbox takes)
  CMD_AUDIO_PULL = 14,   // MessageId, Offset (bytes received), Length (room for this many more)
  CMD_AUDIO_STOP = 15,   // MessageId
  CMD_APPROVE = 16,      // SessionId, MessageId (the request), State (ApprovalChoice)
  CMD_PET_PULL = 17,     // State (PetState): send this animation's frames
  CMD_OPEN_ON_PHONE = 18, // SessionId; only offered with CONFIG_FLAG_OPEN_ON_PHONE
} Command;

// Phone -> watch message types (MESSAGE_KEY_Type)
typedef enum {
  TYPE_SESSION = 1,        // Index, Total, SessionId, Title, Flags
  TYPE_MESSAGE = 2,        // SessionId, Index, Total, MessageId, Role, Flags, Text
  TYPE_STATUS = 3,         // State (ConnState), Detail
  TYPE_REPLY = 4,          // SessionId, MessageId, Title, Text, Flags
  TYPE_PLAYBACK = 5,       // MessageId, State (PlaybackState), Detail
  TYPE_SUBMIT = 6,         // SessionId, State (SubmitState), Detail
  TYPE_SESSION_OPENED = 7, // SessionId, Title, Flags
  TYPE_AUDIO = 8,          // Index, Total, SessionId, MessageId, Title, Text (preview), Flags, Time
  TYPE_AUDIO_START = 9,    // MessageId, Length (PCM bytes; 0 = failed), State (PCM format), Detail
  TYPE_AUDIO_DATA = 10,    // MessageId, Offset, Data
  TYPE_AUDIO_ROUTE = 11,   // State (1 = headphones connected to the phone)
  TYPE_STREAM = 12,        // SessionId, Text: the reply so far, while Hermes writes it
  TYPE_CONFIG = 13,        // State (QuickLaunch), Flags (CONFIG_FLAG_*): watch options, set in the phone app
  TYPE_APPROVAL = 14,      // SessionId, MessageId (the request), Title, Text, Flags (choices), State (0 open, 1 closed)
  TYPE_PET = 15,           // State (PetState), Flags (PET_FLAG_*), Title (sprite revision: frames from another are stale)
  TYPE_PET_DATA = 16,      // Index (PetState), Offset, Total (animation bytes), Data: one piece of an animation
  TYPE_SESSION_LIST = 17,  // Index (page), Total (pages; 0 = no sessions), Data: several sessions, newest first,
                           // each flags, id length, title length (one byte each), id, title
} MessageType;

// HELLO Flags.
#define HELLO_FLAG_APPROVALS 1 // answers approval requests on the watch
#define HELLO_FLAG_PET       2 // can show the pet home screen
#define HELLO_FLAG_SESSION_LIST 4 // takes sessions as SESSION_LIST pages rather than one SESSION each

// CONFIG Flags.
#define CONFIG_FLAG_PET_HOME 1 // Home is the pet, when Hermes has one
#define CONFIG_FLAG_OPEN_ON_PHONE 2 // the phone can open a conversation in the Hermes app

// PET Flags.
#define PET_FLAG_AVAILABLE 1 // Hermes has a pet and the phone can draw it

// What the pet is doing: Hermes' seven pet animations (agent/pet/constants.py PetState).
typedef enum {
  PET_IDLE = 0,
  PET_RUN = 1,     // running a tool
  PET_REVIEW = 2,  // thinking
  PET_WAITING = 3, // needs you
  PET_WAVE = 4,    // just replied
  PET_JUMP = 5,    // all done
  PET_FAILED = 6,
  PET_STATE_COUNT = 7,
} PetState;

// Hermes' answers to an approval request; an APPROVAL's Flags offer them as bits (1 << choice).
typedef enum {
  APPROVAL_ONCE = 0,
  APPROVAL_SESSION = 1,
  APPROVAL_ALWAYS = 2,
  APPROVAL_DENY = 3,
  APPROVAL_CHOICES = 4,
} ApprovalChoice;

typedef enum {
  CONN_OK = 0,
  CONN_OFFLINE = 1,        // Hermes unreachable; cached data shown
  CONN_STALE = 2,          // data older than refresh window
  CONN_NOT_CONFIGURED = 3, // companion has no Hermes URL / key
  CONN_AUTH_ERROR = 4,
  CONN_ERROR = 5,
} ConnState;

typedef enum {
  PLAYBACK_IDLE = 0,
  PLAYBACK_PLAYING = 1,
  PLAYBACK_PAUSED = 2,
  PLAYBACK_NEEDS_SPEAKER = 3, // no headphones; watch must explicitly ask for speaker
  PLAYBACK_ERROR = 4,
  PLAYBACK_DONE = 5,
} PlaybackState;

typedef enum {
  SUBMIT_NONE = 0,
  SUBMIT_QUEUED = 1,
  SUBMIT_WORKING = 2,   // Hermes accepted the turn and is running it
  SUBMIT_COMPLETED = 3,
  SUBMIT_FAILED = 4,    // Hermes reported failure; nothing more will happen
  SUBMIT_UNCERTAIN = 5, // connection lost mid-turn; outcome unknown, not resent
  SUBMIT_READ_ONLY = 6, // not sendable here: Hermes refused, or Telegram replies are off on the phone
  SUBMIT_CANCELLED = 7,
} SubmitState;

typedef enum {
  ROUTE_HEADPHONES = 0, // headphones only; the phone refuses rather than switch to its speaker
  ROUTE_SPEAKER = 1,    // the phone's own speaker, even while headphones are connected
} PlaybackRoute;

typedef enum {
  ROLE_USER = 0,
  ROLE_ASSISTANT = 1,
  ROLE_TOOL = 2,
  ROLE_SYSTEM = 3,
} Role;

// Session flags
#define SESSION_FLAG_UNREAD    (1 << 0)
#define SESSION_FLAG_TELEGRAM  (1 << 1)
#define SESSION_FLAG_READ_ONLY (1 << 2)
#define SESSION_FLAG_ACTIVE    (1 << 3)

// Message flags
#define MESSAGE_FLAG_TRUNCATED (1 << 0)
#define MESSAGE_FLAG_HAS_AUDIO (1 << 1)
#define MESSAGE_FLAG_PENDING   (1 << 2)
#define MESSAGE_FLAG_REQUESTED (1 << 3) // a REPLY the watch asked for, not a new alert
#define MESSAGE_FLAG_OPEN      (1 << 4) // a REPLY to open at once (the phone's "Open in Wristbound")
#define MESSAGE_FLAG_PLAY      (1 << 5) // with OPEN: also play it (the phone's "Play audio")

// Recent audio flags
#define AUDIO_FLAG_NEW      (1 << 0)
#define AUDIO_FLAG_TELEGRAM (1 << 1)
