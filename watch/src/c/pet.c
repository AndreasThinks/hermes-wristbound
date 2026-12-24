#include "pet.h"

#if defined(PET_ENABLED)

#include "approval.h"
#include "comm.h"
#include "model.h"
#include "protocol.h"
#include "theme.h"

// One animation as the phone sends it (see docs/PROTOCOL.md, "Pet animations"):
//   version (1), width, height, frames, colours, palette[colours] (GColor8),
//   u16 little-endian offset of each frame into the data, then the data.
// A frame is run-length coded, rows top to bottom: each byte is (run - 1) << 4 | colour, a run
// of 1 to 16 pixels. Colour 0 is see-through.
#define BLOB_VERSION 1
#define BLOB_HEAD 5

#if defined(PBL_PLATFORM_EMERY)
#define BOX 90
#elif defined(PBL_PLATFORM_GABBRO)
// Round: the pet stays inside the dial and clear of the button keys.
#define BOX 84
#else
#define BOX 63
#endif
#define SCALE 2
// Animations stay while the heap has room to spare (so a pet flicking between two states does not
// fetch them again each time); the least recently shown go first. 64 KB watches keep one or two.
#if defined(PBL_PLATFORM_EMERY) || defined(PBL_PLATFORM_GABBRO)
#define MAX_BYTES 16000
#define HEAP_RESERVE 20000
#else
#define MAX_BYTES 6000
#define HEAP_RESERVE 7000
#endif

#define LOOP_MS 1100
// After a change or a press the pet moves for this long; then an idle pet rests and stirs now
// and then. A busy pet keeps moving while you look.
#define LIVELY_MS 30000
#define STIR_MS 8000
// A pull is given up on (and asked again) only when nothing of it has arrived for this long: a
// big animation over a slow Bluetooth link can take longer than this in all.
#define PULL_STALL_MS 10000
// Then at most this many tries per animation, until the pet changes or the screen comes back:
// endless retries would keep the Bluetooth link busy and hold up everything else.
#define PULL_TRIES 3

#define TOP 18 // under the labels (rectangular screens)
#define RAIL PBL_IF_ROUND_ELSE(0, 14)

typedef struct {
  uint8_t *data;
  uint32_t total;
  uint32_t received;
  uint32_t used; // when it was last wanted, to pick what to let go
} Anim;

static Window *s_home;
static PetActions s_actions;
static Window *s_window;
static Layer *s_layer;
static AppTimer *s_timer;
static AppTimer *s_pull_timer;

static Anim s_anims[PET_STATE_COUNT];
static PetState s_state = PET_IDLE;
static bool s_available;
// The phone has said what the pet is doing since the app opened: only then ask it for frames.
static bool s_heard;
static char s_revision[24];
static int s_pulling = -1;
static uint8_t s_tries[PET_STATE_COUNT];
static int s_frame;
static int s_drawn = PET_IDLE; // the animation on screen (the wanted one may still be on its way)
static uint32_t s_lively_until;
static uint32_t s_next_stir;

#define PERSIST_PET_AVAILABLE 5

static uint32_t prv_now(void) {
  time_t s;
  uint16_t ms;
  time_ms(&s, &ms);
  return (uint32_t)s * 1000 + ms;
}

// Milliseconds from now until `t` (negative once past). The clock in ms wraps every 49 days and
// the watch's time can be set back, so compare by difference, never by size.
static int32_t prv_until(uint32_t t) {
  return (int32_t)(t - prv_now());
}

uint8_t pet_box(void) { return BOX; }
uint8_t pet_bits(void) { return PBL_IF_COLOR_ELSE(4, 1); }
uint16_t pet_max_bytes(void) { return MAX_BYTES; }

// ---------------------------------------------------------------------------
// Animations

static bool prv_ready(int state) {
  const Anim *a = &s_anims[state];
  return a->data && a->received == a->total && a->total > BLOB_HEAD && a->data[0] == BLOB_VERSION;
}

static void prv_free(int state) {
  free(s_anims[state].data);
  s_anims[state] = (Anim) { 0 };
  if (state == s_drawn && s_layer) {
    layer_mark_dirty(s_layer);
  }
}

static void prv_free_all(void) {
  for (int i = 0; i < PET_STATE_COUNT; i++) {
    prv_free(i);
  }
}

static int prv_frames(int state) {
  return prv_ready(state) ? s_anims[state].data[3] : 0;
}

static void prv_want(void);

static void prv_pull_stalled(void *ctx) {
  s_pull_timer = NULL;
  if (s_pulling >= 0) {
    APP_LOG(APP_LOG_LEVEL_WARNING, "pet: animation %d stalled", s_pulling);
    prv_free(s_pulling); // half an animation is no use
  }
  s_pulling = -1;
  prv_want();
}

// (Re)start the wait for the pulled animation's next piece.
static void prv_pull_alive(void) {
  if (s_pull_timer) {
    app_timer_reschedule(s_pull_timer, PULL_STALL_MS);
  } else {
    s_pull_timer = app_timer_register(PULL_STALL_MS, prv_pull_stalled, NULL);
  }
}

static void prv_pull_done(void) {
  s_pulling = -1;
  if (s_pull_timer) {
    app_timer_cancel(s_pull_timer);
    s_pull_timer = NULL;
  }
}

static void prv_pull(int state) {
  if (!s_heard || !s_available || prv_ready(state) || s_pulling >= 0 || s_tries[state] >= PULL_TRIES) {
    return;
  }
  s_tries[state]++;
  s_pulling = state;
  prv_pull_alive();
  comm_pet_pull((uint8_t)state);
}

// Ask for what is missing: the wanted animation first, then idle to fall back on.
static void prv_want(void) {
  if (!s_window || !window_stack_contains_window(s_window)) {
    return;
  }
  if (!prv_ready(s_state)) {
    prv_pull(s_state);
  } else if (!prv_ready(PET_IDLE)) {
    prv_pull(PET_IDLE);
  }
}

// Let go of one animation to make room, never the wanted one, the one arriving, or `keep`:
// the least recently wanted first, then idle, and the one on screen last. False if none is left.
static bool prv_evict_one(int keep) {
  int victim = -1;
  int best = 0;
  for (int i = 0; i < PET_STATE_COUNT; i++) {
    if (!s_anims[i].data || i == (int)s_state || i == s_pulling || i == keep) {
      continue;
    }
    // Lower goes first: plain ones by age, then idle, then what is on screen.
    int rank = (i == s_drawn) ? 2 : (i == PET_IDLE) ? 1 : 0;
    int32_t age = -prv_until(s_anims[i].used);
    if (victim < 0 || rank < best || (rank == best && age > -prv_until(s_anims[victim].used))) {
      victim = i;
      best = rank;
    }
  }
  if (victim < 0) {
    return false;
  }
  prv_free(victim);
  return true;
}

// Keep what fits: let animations go while the heap is short of `room` bytes to spare.
static void prv_trim(uint32_t room) {
  while (heap_bytes_free() < room && prv_evict_one(-1)) {
  }
}

// ---------------------------------------------------------------------------
// Animation timing

static void prv_tick(void *ctx);

static void prv_schedule(void) {
  if (s_timer) {
    app_timer_cancel(s_timer);
    s_timer = NULL;
  }
  if (!s_layer) {
    return;
  }
  int frames = prv_frames(s_drawn);
  if (frames <= 1) {
    return;
  }
  bool moving = s_drawn != PET_IDLE || prv_until(s_lively_until) > 0 || s_frame != 0;
  if (moving) {
    s_timer = app_timer_register(LOOP_MS / frames, prv_tick, NULL);
  } else {
    // Resting on the first frame: stir again in a while (never longer than STIR_MS from now,
    // whatever the clock did meanwhile).
    int32_t wait = prv_until(s_next_stir);
    if (wait <= 0 || wait > STIR_MS) {
      wait = STIR_MS;
      s_next_stir = prv_now() + STIR_MS;
    }
    s_timer = app_timer_register((uint32_t)wait, prv_tick, NULL);
  }
}

static void prv_tick(void *ctx) {
  s_timer = NULL;
  int frames = prv_frames(s_drawn);
  if (frames > 0) {
    s_frame = (s_frame + 1) % frames;
    if (s_frame == 0) {
      s_next_stir = prv_now() + STIR_MS;
    }
  }
  layer_mark_dirty(s_layer);
  prv_schedule();
}

static void prv_lively(void) {
  s_lively_until = prv_now() + LIVELY_MS;
  prv_schedule();
}

// Show the wanted animation if it is here, else idle, else whatever is on screen.
static void prv_pick(void) {
  int pick = prv_ready(s_state) ? (int)s_state : prv_ready(PET_IDLE) ? PET_IDLE : -1;
  if (pick >= 0) {
    s_anims[pick].used = prv_now();
  }
  if (pick >= 0 && pick != s_drawn) {
    s_drawn = pick;
    s_frame = 0;
  }
  if (s_layer) {
    layer_mark_dirty(s_layer);
  }
  prv_schedule();
}

// ---------------------------------------------------------------------------
// Drawing

// Draw one frame with every pixel doubled, straight into the frame buffer: no bitmap to hold.
static void prv_draw_frame(GContext *ctx, const Anim *a, int frame, GPoint origin) {
  const uint8_t *d = a->data;
  int w = d[1];
  int h = d[2];
  int frames = d[3];
  int colours = d[4];
  const uint8_t *palette = d + BLOB_HEAD;
  const uint8_t *offsets = palette + colours;
  const uint8_t *data = offsets + frames * 2;
  const uint8_t *end = a->data + a->total;
  if (data > end || frame >= frames) {
    return;
  }
  const uint8_t *p = data + (offsets[frame * 2] | (offsets[frame * 2 + 1] << 8));
  GBitmap *fb = graphics_capture_frame_buffer(ctx);
  if (!fb) {
    return;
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
}

static const char *prv_state_label(void) {
  if (g_model.conn != CONN_OK) {
    return g_model.conn_detail[0] ? g_model.conn_detail : "Offline";
  }
  switch (s_state) {
    case PET_RUN: return "Working";
    case PET_REVIEW: return "Thinking";
    case PET_WAITING: return "Needs you";
    case PET_WAVE: return "Replied";
    case PET_JUMP: return "Done";
    case PET_FAILED: return "Failed";
    default: return "> Connected";
  }
}

static int prv_unread(void) {
  int n = 0;
  for (int i = 0; i < g_model.session_count; i++) {
    n += (g_model.sessions[i].flags & SESSION_FLAG_UNREAD) ? 1 : 0;
  }
  return n;
}

// A small key beside each button: Up continues, Select starts a new session (or opens the
// question Hermes is waiting on), Down lists the sessions.
static void prv_draw_hint(GContext *ctx, GPoint c, int kind, bool primary) {
  GColor ink = primary ? THEME_BG : THEME_META;
  GRect box = GRect(c.x - 6, c.y - 7, 12, 14);
  if (primary) {
    graphics_context_set_fill_color(ctx, THEME_SIGNAL);
    graphics_fill_rect(ctx, box, 0, GCornerNone);
  } else {
    graphics_context_set_stroke_color(ctx, THEME_DIM);
    graphics_draw_rect(ctx, box);
  }
  graphics_context_set_stroke_color(ctx, ink);
  graphics_context_set_fill_color(ctx, ink);
  switch (kind) {
    case 0: // continue: a bent arrow
      graphics_draw_line(ctx, GPoint(c.x - 3, c.y - 3), GPoint(c.x + 1, c.y - 3));
      graphics_draw_line(ctx, GPoint(c.x + 1, c.y - 3), GPoint(c.x + 1, c.y + 3));
      graphics_draw_line(ctx, GPoint(c.x - 1, c.y + 1), GPoint(c.x + 1, c.y + 3));
      graphics_draw_line(ctx, GPoint(c.x + 3, c.y + 1), GPoint(c.x + 1, c.y + 3));
      break;
    case 1: // new session: a microphone; a question: an exclamation mark
      if (approval_pending_session()) {
        graphics_fill_rect(ctx, GRect(c.x - 1, c.y - 4, 2, 5), 0, GCornerNone);
        graphics_fill_rect(ctx, GRect(c.x - 1, c.y + 3, 2, 2), 0, GCornerNone);
      } else {
        graphics_fill_rect(ctx, GRect(c.x - 1, c.y - 4, 3, 5), 0, GCornerNone);
        graphics_draw_line(ctx, GPoint(c.x - 3, c.y), GPoint(c.x - 3, c.y + 1));
        graphics_draw_line(ctx, GPoint(c.x + 3, c.y), GPoint(c.x + 3, c.y + 1));
        graphics_draw_line(ctx, GPoint(c.x - 2, c.y + 2), GPoint(c.x + 2, c.y + 2));
        graphics_draw_line(ctx, GPoint(c.x, c.y + 3), GPoint(c.x, c.y + 4));
      }
      break;
    default: // sessions: a list
      for (int i = -3; i <= 3; i += 3) {
        graphics_draw_line(ctx, GPoint(c.x - 3, c.y + i), GPoint(c.x + 3, c.y + i));
      }
      break;
  }
}

static void prv_draw(Layer *layer, GContext *ctx) {
  GRect b = layer_get_bounds(layer);
  graphics_context_set_fill_color(ctx, THEME_BG);
  graphics_fill_rect(ctx, b, 0, GCornerNone);

  // What it is doing, and how many replies wait, in pixel caps along the top.
  bool trouble = g_model.conn != CONN_OK;
  GColor head = (s_state == PET_WAITING && !trouble) ? THEME_SIGNAL : (trouble ? THEME_FG : THEME_META);
  char badge[16] = "";
  int unread = prv_unread();
  if (unread > 0) {
    snprintf(badge, sizeof(badge), "%d new", unread);
  }
#if defined(PBL_ROUND)
  theme_draw_label(ctx, GRect(20, 12, b.size.w - 40, 12), prv_state_label(), head, GTextAlignmentCenter);
  if (badge[0]) {
    theme_draw_label(ctx, GRect(20, 22, b.size.w - 40, 12), badge, THEME_SIGNAL, GTextAlignmentCenter);
  }
#else
  theme_draw_label(ctx, GRect(4, 3, b.size.w - RAIL - 8, 12), prv_state_label(), head, GTextAlignmentLeft);
  if (badge[0]) {
    theme_draw_label(ctx, GRect(4, 3, b.size.w - RAIL - 8, 12), badge, THEME_SIGNAL, GTextAlignmentRight);
  }
#endif

  // The pet, centred in what is left.
  if (prv_ready(s_drawn)) {
    const Anim *a = &s_anims[s_drawn];
    int w = a->data[1] * SCALE;
    int h = a->data[2] * SCALE;
#if defined(PBL_ROUND)
    // Centred on the dial, a little low to clear the labels.
    GPoint origin = GPoint((b.size.w - w) / 2, (b.size.h - h) / 2 + 8);
#else
    GPoint origin = GPoint((b.size.w - RAIL - w) / 2, TOP + (b.size.h - TOP - h) / 2);
#endif
    prv_draw_frame(ctx, a, s_frame, origin);
  }

  // The button keys down the right-hand edge (round: following the dial).
  static const int8_t ys[3] = { PBL_IF_ROUND_ELSE(24, 20), 50, PBL_IF_ROUND_ELSE(76, 80) };
  for (int i = 0; i < 3; i++) {
    int y = b.size.h * ys[i] / 100;
    int x = b.size.w - 8;
#if defined(PBL_ROUND)
    int r = b.size.w / 2 - 10;
    int dy = y - b.size.h / 2;
    int dx = 0;
    while ((dx + 1) * (dx + 1) + dy * dy <= r * r) {
      dx++;
    }
    x = b.size.w / 2 + dx - 2;
#endif
    prv_draw_hint(ctx, GPoint(x, y), i, i == 1);
  }
}

// ---------------------------------------------------------------------------
// Buttons

static void prv_press(void (*action)(void)) {
  prv_lively();
  if (action) {
    action();
  }
}

static void prv_up(ClickRecognizerRef r, void *ctx) {
  prv_press(g_model.open_session_id[0] ? s_actions.continue_last : s_actions.sessions);
}

static void prv_select(ClickRecognizerRef r, void *ctx) {
  if (approval_pending_session()) {
    prv_lively();
    approval_reopen();
    return;
  }
  prv_press(s_actions.new_session);
}

static void prv_select_long(ClickRecognizerRef r, void *ctx) {
  prv_press(s_actions.refresh);
}

static void prv_down(ClickRecognizerRef r, void *ctx) {
  prv_press(s_actions.sessions);
}

static void prv_down_long(ClickRecognizerRef r, void *ctx) {
  prv_press(s_actions.audio);
}

static void prv_back(ClickRecognizerRef r, void *ctx) {
  // The pet is Home: Back leaves the app, as it does from the menu.
  window_stack_pop_all(true);
}

static void prv_clicks(void *ctx) {
  window_single_click_subscribe(BUTTON_ID_UP, prv_up);
  window_single_click_subscribe(BUTTON_ID_SELECT, prv_select);
  window_long_click_subscribe(BUTTON_ID_SELECT, 0, prv_select_long, NULL);
  window_single_click_subscribe(BUTTON_ID_DOWN, prv_down);
  window_long_click_subscribe(BUTTON_ID_DOWN, 0, prv_down_long, NULL);
  window_single_click_subscribe(BUTTON_ID_BACK, prv_back);
}

// ---------------------------------------------------------------------------
// Window

static void prv_load(Window *window) {
  Layer *root = window_get_root_layer(window);
  s_layer = layer_create(layer_get_bounds(root));
  layer_set_update_proc(s_layer, prv_draw);
  layer_add_child(root, s_layer);
}

static void prv_unload(Window *window) {
  if (s_timer) {
    app_timer_cancel(s_timer);
    s_timer = NULL;
  }
  layer_destroy(s_layer);
  s_layer = NULL;
}

static void prv_appear(Window *window) {
  // Back on screen: animations that failed earlier get another chance.
  memset(s_tries, 0, sizeof(s_tries));
  prv_lively();
  prv_want();
  prv_pick();
}

static void prv_disappear(Window *window) {
  // Nobody is looking: stop drawing.
  if (s_timer) {
    app_timer_cancel(s_timer);
    s_timer = NULL;
  }
}

void pet_init(Window *home, PetActions actions) {
  s_home = home;
  s_actions = actions;
  s_window = window_create();
  window_set_background_color(s_window, THEME_BG);
  window_set_click_config_provider(s_window, prv_clicks);
  window_set_window_handlers(s_window, (WindowHandlers) {
    .load = prv_load,
    .unload = prv_unload,
    .appear = prv_appear,
    .disappear = prv_disappear,
  });
  // Last time there was a pet: show it at once rather than the menu first. The phone says
  // otherwise within a second if that changed.
  s_available = persist_exists(PERSIST_PET_AVAILABLE) && persist_read_bool(PERSIST_PET_AVAILABLE);
}

void pet_deinit(void) {
  if (s_pull_timer) {
    app_timer_cancel(s_pull_timer);
  }
  prv_free_all();
  window_destroy(s_window);
  s_window = NULL;
}

bool pet_showing(void) {
  return s_window && window_stack_contains_window(s_window);
}

bool pet_wanted(void) {
  return s_window && g_model.pet_home && s_available;
}

bool pet_on_top(void) {
  return s_window && window_stack_get_top_window() == s_window;
}

void pet_sync(void) {
  if (!s_window) {
    return;
  }
  bool want = g_model.pet_home && s_available;
  bool shown = window_stack_contains_window(s_window);
  if (want && !shown && window_stack_get_top_window() == s_home) {
    window_stack_push(s_window, false);
  } else if (!want && shown) {
    window_stack_remove(s_window, false);
  }
  if (!want) {
    prv_free_all();
  }
}

void pet_redraw(void) {
  if (s_layer) {
    layer_mark_dirty(s_layer);
  }
}

void pet_on_state(uint8_t state, uint8_t flags, const char *revision) {
  bool available = flags & PET_FLAG_AVAILABLE;
  s_heard = true;
  if (strcmp(revision, s_revision) != 0) {
    // Another pet, or the same one redrawn: the frames held are stale.
    prv_pull_done();
    prv_free_all();
    memset(s_tries, 0, sizeof(s_tries));
    strncpy(s_revision, revision, sizeof(s_revision) - 1);
  }
  if (available != s_available) {
    s_available = available;
    persist_write_bool(PERSIST_PET_AVAILABLE, available);
  }
  PetState next = state < PET_STATE_COUNT ? (PetState)state : PET_IDLE;
  if (next != s_state) {
    s_state = next;
    s_lively_until = prv_now() + LIVELY_MS;
  }
  pet_sync();
  prv_trim(HEAP_RESERVE);
  prv_want();
  prv_pick();
}

void pet_on_data(uint8_t state, uint32_t offset, uint32_t total, const uint8_t *data, uint16_t length) {
  if (state >= PET_STATE_COUNT || total == 0 || total > MAX_BYTES) {
    return;
  }
  Anim *a = &s_anims[state];
  if (offset == 0) {
    if (prv_ready(state) && state != s_pulling) {
      return; // a late copy of one already here (an earlier pull that was given up on)
    }
    prv_free(state);
    // Room for it with some to spare, letting older animations go; if the heap is in pieces,
    // let more go until it fits.
    prv_trim(total + HEAP_RESERVE / 2);
    a->data = malloc(total);
    while (!a->data && prv_evict_one(state)) {
      a->data = malloc(total);
    }
    if (!a->data) {
      APP_LOG(APP_LOG_LEVEL_WARNING, "pet: no room for %lu bytes", (unsigned long)total);
      if (s_pulling == (int)state) {
        prv_pull_done();
        s_tries[state] = PULL_TRIES; // asking again would only fail again
      }
      return;
    }
    a->total = total;
    a->used = prv_now();
  }
  if (!a->data || a->total != total || offset != a->received || offset + length > total) {
    return; // out of step: dropped, asked for again once the pull stalls
  }
  memcpy(a->data + offset, data, length);
  a->received += length;
  if (s_pulling == (int)state) {
    prv_pull_alive();
  }
  if (a->received == a->total) {
    if (s_pulling == (int)state) {
      prv_pull_done();
    }
    if (prv_ready(state)) {
      s_tries[state] = 0;
    } else {
      prv_free(state);
    }
    prv_pick();
    prv_want();
  }
}

#endif
