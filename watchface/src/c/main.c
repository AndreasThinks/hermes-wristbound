#include "face.h"
#include "pet.h"
#include "scene.h"

Face g_face;

static Window *s_window;
static Layer *s_layer;
static AppTimer *s_wake;

#define PERSIST_NEWS 1
// Each piece of an animation; the inbox holds one with room for its keys.
#define CHUNK_BUDGET 900
#define INBOX 1100
#define OUTBOX 128
#define RETRY_MS 3000

uint32_t face_now(void) {
  time_t s;
  uint16_t ms;
  time_ms(&s, &ms);
  return (uint32_t)s * 1000 + ms;
}

// ---------------------------------------------------------------------------
// Drawing, and waking up when the picture changes by itself

static void prv_wake(void *ctx);

static void prv_plan_wake(void) {
  if (s_wake) {
    app_timer_cancel(s_wake);
    s_wake = NULL;
  }
  uint32_t at = scene_next_change();
  if (at) {
    uint32_t now = face_now();
    s_wake = app_timer_register(at > now ? at - now + 10 : 10, prv_wake, NULL);
  }
}

static void prv_wake(void *ctx) {
  s_wake = NULL;
  face_redraw();
}

void face_redraw(void) {
  if (s_layer) {
    layer_mark_dirty(s_layer);
  }
}

static void prv_update(Layer *layer, GContext *ctx) {
  scene_draw(ctx, layer_get_bounds(layer));
  prv_plan_wake();
}

// ---------------------------------------------------------------------------
// The phone

static bool s_sending;
static bool s_hello_due;
static int s_pull_due = -1;
static AppTimer *s_retry;

static void prv_flush(void);

static void prv_retry(void *ctx) {
  s_retry = NULL;
  prv_flush();
}

static void prv_flush(void) {
  if (s_sending || (!s_hello_due && s_pull_due < 0) || !connection_service_peek_pebble_app_connection()) {
    return;
  }
  DictionaryIterator *iter;
  if (app_message_outbox_begin(&iter) != APP_MSG_OK) {
    if (!s_retry) {
      s_retry = app_timer_register(RETRY_MS, prv_retry, NULL);
    }
    return;
  }
  if (s_hello_due) {
    dict_write_uint8(iter, MESSAGE_KEY_Cmd, CMD_HELLO);
    dict_write_uint16(iter, MESSAGE_KEY_TextBudget, CHUNK_BUDGET);
    dict_write_uint8(iter, MESSAGE_KEY_ProtoVersion, PROTO_VERSION);
    dict_write_uint8(iter, MESSAGE_KEY_Flags, HELLO_FLAG_PET);
    dict_write_uint8(iter, MESSAGE_KEY_Index, pet_box());
    dict_write_uint8(iter, MESSAGE_KEY_Total, pet_bits());
    dict_write_uint16(iter, MESSAGE_KEY_Length, pet_max_bytes());
  } else {
    dict_write_uint8(iter, MESSAGE_KEY_Cmd, CMD_PET_PULL);
    dict_write_uint8(iter, MESSAGE_KEY_State, (uint8_t)s_pull_due);
  }
  if (app_message_outbox_send() == APP_MSG_OK) {
    s_sending = true;
  } else if (!s_retry) {
    s_retry = app_timer_register(RETRY_MS, prv_retry, NULL);
  }
}

static void prv_sent(DictionaryIterator *iter, void *ctx) {
  s_sending = false;
  if (s_hello_due) {
    s_hello_due = false;
  } else {
    s_pull_due = -1;
  }
  prv_flush();
}

static void prv_failed(DictionaryIterator *iter, AppMessageResult reason, void *ctx) {
  s_sending = false;
  if (!s_retry) {
    s_retry = app_timer_register(RETRY_MS, prv_retry, NULL);
  }
}

void face_pull(uint8_t state) {
  s_pull_due = state;
  prv_flush();
}

static void prv_hello(void) {
  s_hello_due = true;
  prv_flush();
}

static void prv_news(DictionaryIterator *iter) {
  News n = { 0 };
  Tuple *t;
  if ((t = dict_find(iter, MESSAGE_KEY_State))) n.unread = t->value->uint8;
  if ((t = dict_find(iter, MESSAGE_KEY_Flags))) n.flags = t->value->uint8;
  if ((t = dict_find(iter, MESSAGE_KEY_Title))) strncpy(n.title, t->value->cstring, NEWS_TITLE - 1);
  if ((t = dict_find(iter, MESSAGE_KEY_Text))) strncpy(n.text, t->value->cstring, NEWS_TEXT - 1);
  bool fresh = n.flags & FACE_FLAG_FRESH;
  n.flags &= ~FACE_FLAG_FRESH;
  g_face.news = n;
  persist_write_data(PERSIST_NEWS, &n, sizeof(n));
  if (fresh && n.text[0]) {
    uint32_t now = face_now();
    // A question goes straight up on the sign; anything else comes by post.
    g_face.letter_at = (n.flags & FACE_FLAG_APPROVAL) ? 0 : now;
    g_face.card_until = now + LETTER_MS + CARD_MS;
  }
  face_redraw();
}

static void prv_received(DictionaryIterator *iter, void *ctx) {
  Tuple *type = dict_find(iter, MESSAGE_KEY_Type);
  if (!type) {
    return;
  }
  switch (type->value->uint8) {
    case TYPE_PET: {
      Tuple *state = dict_find(iter, MESSAGE_KEY_State);
      Tuple *flags = dict_find(iter, MESSAGE_KEY_Flags);
      Tuple *rev = dict_find(iter, MESSAGE_KEY_Title);
      pet_on_state(state ? state->value->uint8 : 0, flags ? flags->value->uint8 : 0, rev ? rev->value->cstring : "");
      break;
    }
    case TYPE_PET_DATA: {
      Tuple *index = dict_find(iter, MESSAGE_KEY_Index);
      Tuple *offset = dict_find(iter, MESSAGE_KEY_Offset);
      Tuple *total = dict_find(iter, MESSAGE_KEY_Total);
      Tuple *data = dict_find(iter, MESSAGE_KEY_Data);
      if (index && offset && total && data) {
        pet_on_data(index->value->uint8, offset->value->uint32, total->value->uint32, data->value->data, data->length);
      }
      break;
    }
    case TYPE_FACE:
      prv_news(iter);
      break;
  }
}

static void prv_connection(bool connected) {
  g_face.phone = connected;
  if (connected) {
    prv_hello(); // catch up on whatever happened while apart
    pet_retry();
  }
  face_redraw();
}

// ---------------------------------------------------------------------------
// Time and the wrist

static void prv_minute(struct tm *t, TimeUnits changed) {
  face_redraw();
}

static void prv_tap(AccelAxisType axis, int32_t direction) {
  // A flick: the pet hops, and the latest news comes out again for a moment.
  if (g_face.news.text[0]) {
    uint32_t now = face_now();
    if (now + PEEK_MS > g_face.card_until) {
      g_face.card_until = now + PEEK_MS;
    }
  }
  pet_shake();
  face_redraw();
}

// ---------------------------------------------------------------------------

static void prv_load(Window *window) {
  Layer *root = window_get_root_layer(window);
  s_layer = layer_create(layer_get_bounds(root));
  layer_set_update_proc(s_layer, prv_update);
  layer_add_child(root, s_layer);
}

static void prv_unload(Window *window) {
  layer_destroy(s_layer);
  s_layer = NULL;
}

static void prv_init(void) {
  if (persist_exists(PERSIST_NEWS)) {
    persist_read_data(PERSIST_NEWS, &g_face.news, sizeof(g_face.news));
    g_face.news.text[NEWS_TEXT - 1] = 0;
    g_face.news.title[NEWS_TITLE - 1] = 0;
  }
  g_face.phone = connection_service_peek_pebble_app_connection();
  scene_init();
  pet_init();

  s_window = window_create();
  window_set_background_color(s_window, GColorBlack);
  window_set_window_handlers(s_window, (WindowHandlers) { .load = prv_load, .unload = prv_unload });
  window_stack_push(s_window, false);

  tick_timer_service_subscribe(MINUTE_UNIT, prv_minute);
  accel_tap_service_subscribe(prv_tap);
  connection_service_subscribe((ConnectionHandlers) { .pebble_app_connection_handler = prv_connection });

  app_message_register_inbox_received(prv_received);
  app_message_register_outbox_sent(prv_sent);
  app_message_register_outbox_failed(prv_failed);
  app_message_open(INBOX, OUTBOX);
  prv_hello();
}

static void prv_deinit(void) {
  tick_timer_service_unsubscribe();
  accel_tap_service_unsubscribe();
  connection_service_unsubscribe();
  app_message_deregister_callbacks();
  pet_deinit();
  window_destroy(s_window);
  scene_deinit();
}

int main(void) {
  prv_init();
  app_event_loop();
  prv_deinit();
}
