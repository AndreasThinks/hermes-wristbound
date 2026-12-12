#pragma once

#include <pebble.h>

// Little world: a watch face where your Hermes pet lives in a small pixel landscape. The sky
// follows the time of day, the time floats in it, replies arrive as letters in the mailbox and a
// question from Hermes goes up on a wooden sign. It rests on a still frame and animates only when
// Hermes' state changes or you flick your wrist.
//
// The Wristbound companion feeds it over the watchapp's protocol (docs/PROTOCOL.md, "Watch
// face"): the same message keys, HELLO and PET_PULL from the face, PET, PET_DATA and FACE back.

#define PROTO_VERSION 6

// The big screens (Time 2, Round 2) get larger type and a larger pet.
#if defined(PBL_PLATFORM_EMERY) || defined(PBL_PLATFORM_GABBRO)
#define IF_LARGE_ELSE(a, b) (a)
#else
#define IF_LARGE_ELSE(a, b) (b)
#endif

enum { CMD_HELLO = 1, CMD_PET_PULL = 17 };
enum { TYPE_PET = 15, TYPE_PET_DATA = 16, TYPE_FACE = 17 };

#define HELLO_FLAG_PET 2
#define PET_FLAG_AVAILABLE 1

// FACE Flags.
#define FACE_FLAG_APPROVAL 1 // Text is a question Hermes is waiting on
#define FACE_FLAG_AUDIO 2    // the reply carries Hermes audio
#define FACE_FLAG_FAILED 4   // the latest news is a turn that failed
#define FACE_FLAG_FRESH 8    // it just happened: deliver the letter

typedef enum {
  PET_IDLE = 0,
  PET_RUN = 1,
  PET_REVIEW = 2,
  PET_WAITING = 3,
  PET_WAVE = 4,
  PET_JUMP = 5,
  PET_FAILED = 6,
  PET_STATE_COUNT = 7,
} PetState;

#define NEWS_TITLE 48
#define NEWS_TEXT 161

// What the phone last told the face; kept across restarts so the face is never blank.
typedef struct {
  uint8_t unread;
  uint8_t flags;
  char title[NEWS_TITLE];
  char text[NEWS_TEXT];
} News;

typedef struct {
  News news;
  bool phone;          // the phone is connected
  uint32_t card_until; // show the note until then (ms)
  uint32_t letter_at;  // a letter set off then (ms); 0 for none
} Face;

extern Face g_face;

// Milliseconds, for timing animations.
uint32_t face_now(void);
void face_redraw(void);
// Ask the phone for one pet animation.
void face_pull(uint8_t state);

#define LETTER_MS 1200
#define CARD_MS 8000
#define PEEK_MS 5000
