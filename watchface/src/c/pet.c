#include "pet.h"

// One animation as the phone sends it: version (1), width, height, frames, colours,
// palette[colours] (GColor8), u16 little-endian offset of each frame, then run-length data: each
// byte is (run - 1) << 4 | colour, rows top to bottom; colour 0 is see-through.
#define BLOB_VERSION 1
#define BLOB_HEAD 5
#define SCALE 2

#if defined(PBL_PLATFORM_EMERY)
#define BOX 40
#elif defined(PBL_PLATFORM_GABBRO)
#define BOX 46
#elif defined(PBL_PLATFORM_CHALK)
#define BOX 30
#else
#define BOX 28
#endif

#if defined(PBL_PLATFORM_EMERY) || defined(PBL_PLATFORM_GABBRO)
#define MAX_BYTES 9000
#else
#define MAX_BYTES 5000
#endif

#define LOOP_MS 1100
// A change or a flick plays this long, then the pet rests on its first frame.
#define LIVELY_MS 3300
#define PULL_TIMEOUT_MS 12000

typedef struct {
  uint8_t *data;
  uint32_t total;
  uint32_t received;
} Anim;

static Anim s_anims[PET_STATE_COUNT];
static PetState s_state = PET_IDLE;
static bool s_available;
static bool s_heard;
static char s_revision[24];
static int s_pulling = -1;
static int s_drawn = -1;
static int s_frame;
static uint32_t s_lively_until;
static uint32_t s_jump_until;
static AppTimer *s_timer;
static AppTimer *s_pull_timer;

uint8_t pet_box(void) { return BOX; }
uint8_t pet_bits(void) { return PBL_IF_COLOR_ELSE(4, 1); }
uint16_t pet_max_bytes(void) { return MAX_BYTES; }
PetState pet_state(void) { return s_state; }

static bool prv_ready(int state) {
  const Anim *a = &s_anims[state];
  return a->data && a->received == a->total && a->total > BLOB_HEAD && a->data[0] == BLOB_VERSION;
}

static void prv_free(int state) {
  free(s_anims[state].data);
  s_anims[state] = (Anim) { 0 };
}

static void prv_free_all(void) {
  for (int i = 0; i < PET_STATE_COUNT; i++) {
    prv_free(i);
  }
}

static int prv_frames(int state) {
  return state >= 0 && prv_ready(state) ? s_anims[state].data[3] : 0;
}

// ---------------------------------------------------------------------------
// Pulling frames

static void prv_want(void);

static void prv_pull_timeout(void *ctx) {
  s_pull_timer = NULL;
  s_pulling = -1;
  prv_want();
}

static bool prv_pull(int state) {
  if (prv_ready(state)) {
    return false;
  }
  s_pulling = state;
  if (s_pull_timer) {
    app_timer_cancel(s_pull_timer);
  }
  s_pull_timer = app_timer_register(PULL_TIMEOUT_MS, prv_pull_timeout, NULL);
  face_pull((uint8_t)state);
  return true;
}

// What it is doing first, then idle to rest on, then jump for a flick.
static void prv_want(void) {
  if (!s_heard || !s_available || s_pulling >= 0) {
    return;
  }
  if (prv_pull(s_state) || prv_pull(PET_IDLE)) {
    return;
  }
  if (heap_bytes_free() > MAX_BYTES * 2) {
    prv_pull(PET_JUMP);
  }
}

// Keep the current animation, idle and jump.
static void prv_trim(void) {
  for (int i = 0; i < PET_STATE_COUNT; i++) {
    if (i != (int)s_state && i != PET_IDLE && i != PET_JUMP && i != s_pulling) {
      prv_free(i);
    }
  }
}

void pet_retry(void) {
  s_pulling = -1;
  prv_want();
}

// ---------------------------------------------------------------------------
// Timing

static int prv_wanted_anim(void) {
  uint32_t now = face_now();
  if (now < s_jump_until && prv_ready(PET_JUMP)) {
    return PET_JUMP;
  }
  if (prv_ready(s_state)) {
    return s_state;
  }
  return prv_ready(PET_IDLE) ? PET_IDLE : -1;
}

bool pet_moving(void) {
  return face_now() < s_lively_until;
}

static void prv_tick(void *ctx);

static void prv_schedule(void) {
  if (s_timer) {
    app_timer_cancel(s_timer);
    s_timer = NULL;
  }
  int frames = prv_frames(s_drawn);
  // Keep going until the loop is back at its first frame, so it never rests mid-step.
  if (frames > 1 && (pet_moving() || s_frame != 0)) {
    s_timer = app_timer_register(LOOP_MS / frames, prv_tick, NULL);
  }
}

static void prv_pick(void) {
  int pick = prv_wanted_anim();
  if (pick != s_drawn) {
    s_drawn = pick;
    s_frame = 0;
  }
}

static void prv_tick(void *ctx) {
  s_timer = NULL;
  int frames = prv_frames(s_drawn);
  if (frames > 0) {
    s_frame = (s_frame + 1) % frames;
  }
  if (s_frame == 0) {
    prv_pick(); // the jump is over: back to what it is doing
  }
  face_redraw();
  prv_schedule();
}

static void prv_lively(uint32_t ms) {
  uint32_t until = face_now() + ms;
  if (until > s_lively_until) {
    s_lively_until = until;
  }
  prv_pick();
  face_redraw();
  prv_schedule();
}

void pet_shake(void) {
  s_jump_until = face_now() + LOOP_MS;
  s_drawn = -1; // start the jump from its first frame
  prv_lively(LOOP_MS + LIVELY_MS);
}

// ---------------------------------------------------------------------------
// From the phone

void pet_on_state(uint8_t state, uint8_t flags, const char *revision) {
  s_heard = true;
  s_available = flags & PET_FLAG_AVAILABLE;
  if (strcmp(revision, s_revision) != 0) {
    prv_free_all();
    s_pulling = -1;
    s_drawn = -1;
    strncpy(s_revision, revision, sizeof(s_revision) - 1);
  }
  if (!s_available) {
    prv_free_all();
  }
  PetState next = state < PET_STATE_COUNT ? (PetState)state : PET_IDLE;
  bool changed = next != s_state;
  s_state = next;
  prv_trim();
  prv_want();
  if (changed) {
    prv_lively(LIVELY_MS);
  } else {
    prv_pick();
    face_redraw();
  }
}

void pet_on_data(uint8_t state, uint32_t offset, uint32_t total, const uint8_t *data, uint16_t length) {
  if (state >= PET_STATE_COUNT || total == 0 || total > MAX_BYTES) {
    return;
  }
  Anim *a = &s_anims[state];
  if (offset == 0) {
    prv_free(state);
    a->data = malloc(total);
    if (!a->data) {
      APP_LOG(APP_LOG_LEVEL_WARNING, "pet: no room for %lu bytes", (unsigned long)total);
      s_pulling = -1;
      return;
    }
    a->total = total;
  }
  if (!a->data || a->total != total || offset != a->received || offset + length > total) {
    return;
  }
  memcpy(a->data + offset, data, length);
  a->received += length;
  if (a->received < a->total) {
    return;
  }
  if (s_pulling == state) {
    s_pulling = -1;
    if (s_pull_timer) {
      app_timer_cancel(s_pull_timer);
      s_pull_timer = NULL;
    }
  }
  if (!prv_ready(state)) {
    prv_free(state);
  }
  bool first = s_drawn < 0;
  prv_pick();
  if (first && s_drawn >= 0) {
    prv_lively(LIVELY_MS); // say hello when it first appears
  } else {
    face_redraw();
  }
  prv_want();
}

// ---------------------------------------------------------------------------
// Drawing

int pet_draw(GContext *ctx, GPoint foot) {
  if (!s_available || s_drawn < 0 || !prv_ready(s_drawn)) {
    return 0;
  }
  const Anim *a = &s_anims[s_drawn];
  const uint8_t *d = a->data;
  int w = d[1];
  int h = d[2];
  int frames = d[3];
  int colours = d[4];
  int frame = s_frame < frames ? s_frame : 0;
  const uint8_t *palette = d + BLOB_HEAD;
  const uint8_t *offsets = palette + colours;
  const uint8_t *data = offsets + frames * 2;
  const uint8_t *end = d + a->total;
  if (data > end) {
    return 0;
  }
  const uint8_t *p = data + (offsets[frame * 2] | (offsets[frame * 2 + 1] << 8));
  GPoint origin = GPoint(foot.x - w * SCALE / 2, foot.y - h * SCALE);
  GBitmap *fb = graphics_capture_frame_buffer(ctx);
  if (!fb) {
    return 0;
  }
  GRect fbb = gbitmap_get_bounds(fb);
  int x = 0;
  int y = 0;
  GBitmapDataRowInfo rows[SCALE];
  bool rows_ok[SCALE];
  int rows_for = -1;
  while (p < end && y < h) {
    uint8_t b = *p++;
    int run = (b >> 4) + 1;
    int index = b & 0x0F;
    GColor8 c = (GColor8) { .argb = index < colours ? palette[index] : 0 };
    bool draw = index != 0 && c.a != 0;
    while (run-- > 0 && y < h) {
      if (draw) {
        if (rows_for != y) {
          rows_for = y;
          for (int r = 0; r < SCALE; r++) {
            int fy = origin.y + y * SCALE + r;
            rows_ok[r] = fy >= fbb.origin.y && fy < fbb.origin.y + fbb.size.h;
            if (rows_ok[r]) {
              rows[r] = gbitmap_get_data_row_info(fb, fy);
            }
          }
        }
        for (int r = 0; r < SCALE; r++) {
          if (!rows_ok[r]) {
            continue;
          }
          for (int s = 0; s < SCALE; s++) {
            int fx = origin.x + x * SCALE + s;
            if (fx < rows[r].min_x || fx > rows[r].max_x) {
              continue;
            }
#if defined(PBL_COLOR)
            rows[r].data[fx] = c.argb;
#else
            uint8_t bit = 1 << (fx % 8);
            if (c.argb & 0x3F) {
              rows[r].data[fx / 8] |= bit;
            } else {
              rows[r].data[fx / 8] &= ~bit;
            }
#endif
          }
        }
      }
      if (++x == w) {
        x = 0;
        y++;
      }
    }
  }
  graphics_release_frame_buffer(ctx, fb);
  return h * SCALE;
}

void pet_init(void) {}

void pet_deinit(void) {
  if (s_timer) {
    app_timer_cancel(s_timer);
  }
  if (s_pull_timer) {
    app_timer_cancel(s_pull_timer);
  }
  prv_free_all();
}
