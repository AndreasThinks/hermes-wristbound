#include "model.h"

// Key 1 held the watch's own Telegram filter until protocol v5; the phone owns it now.
#define PERSIST_OLD_INCLUDE_TELEGRAM 1
#define PERSIST_OPEN_SESSION 2
#define PERSIST_QUICK_LAUNCH 3
#define PERSIST_PET_HOME 4
// Key 5 is pet.c's: whether there was a pet last time.
#define PERSIST_SESSIONS_SIZE 6 // bytes in the saved session list; absent while there is none
#define PERSIST_SESSIONS 16     // the list itself, in PERSIST_DATA_MAX_LENGTH pieces from this key on

Model g_model;

#if defined(SESSION_LIST_ENABLED)
// Sessions packed as in SESSION_LIST: flags, id length, title length, id, title.
#define SESSION_HEAD 3
#define SESSIONS_PACKED_MAX (MAX_SESSIONS * (SESSION_HEAD + SESSION_ID_LEN - 1 + TITLE_LEN - 1))

static Session *s_staged; // the list being received, until its last page
static bool s_staging;
static int s_staged_count;
static int s_staged_pages;

static void prv_drop_staged(void) {
  free(s_staged);
  s_staged = NULL;
  s_staging = false;
  s_staged_count = 0;
  s_staged_pages = 0;
}

// Read packed sessions into [out], after the [count] already there. Returns the new count, or
// -1 if the data is cut short.
static int prv_unpack_sessions(Session *out, int count, const uint8_t *data, size_t length) {
  size_t at = 0;
  while (at < length && count < MAX_SESSIONS) {
    if (length - at < SESSION_HEAD) {
      return -1;
    }
    size_t id_len = data[at + 1];
    size_t title_len = data[at + 2];
    if (length - at - SESSION_HEAD < id_len + title_len || id_len >= SESSION_ID_LEN || title_len >= TITLE_LEN) {
      return -1;
    }
    Session *s = &out[count++];
    memset(s, 0, sizeof(*s));
    s->flags = data[at];
    memcpy(s->id, data + at + SESSION_HEAD, id_len);
    memcpy(s->title, data + at + SESSION_HEAD + id_len, title_len);
    at += SESSION_HEAD + id_len + title_len;
  }
  return count;
}

bool model_add_session_page(int index, int total, const uint8_t *data, size_t length) {
  if (index == 0) {
    prv_drop_staged();
    s_staged = malloc(sizeof(Session) * MAX_SESSIONS);
    s_staging = true;
  }
  if (!s_staging || index != s_staged_pages) {
    prv_drop_staged(); // a page went missing: keep the list on screen, the phone sends it again
    return false;
  }
  // With no memory to spare (a pet animation can fill it) the list fills in place instead.
  s_staged_count = prv_unpack_sessions(s_staged ? s_staged : g_model.sessions, s_staged_count, data, length);
  if (s_staged_count < 0) {
    prv_drop_staged();
    return false;
  }
  s_staged_pages++;
  if (s_staged_pages < total) {
    return false;
  }
  if (s_staged) {
    memcpy(g_model.sessions, s_staged, sizeof(Session) * s_staged_count);
  }
  g_model.session_count = s_staged_count;
  g_model.sessions_loading = false;
  g_model.sessions_dirty = true;
  prv_drop_staged();
  return true;
}

static void prv_load_sessions(void) {
  int size = persist_exists(PERSIST_SESSIONS_SIZE) ? persist_read_int(PERSIST_SESSIONS_SIZE) : 0;
  if (size <= 0 || size > SESSIONS_PACKED_MAX) {
    return;
  }
  uint8_t *data = malloc(size);
  if (!data) {
    return;
  }
  bool ok = true;
  for (int at = 0, key = PERSIST_SESSIONS; ok && at < size; at += PERSIST_DATA_MAX_LENGTH, key++) {
    int want = size - at < PERSIST_DATA_MAX_LENGTH ? size - at : PERSIST_DATA_MAX_LENGTH;
    ok = persist_read_data(key, data + at, want) == want;
  }
  int count = ok ? prv_unpack_sessions(g_model.sessions, 0, data, size) : 0;
  free(data);
  g_model.session_count = count > 0 ? count : 0;
  for (int i = 0; i < g_model.session_count; i++) {
    g_model.sessions[i].flags &= ~SESSION_FLAG_ACTIVE; // true then, not necessarily now
  }
}

static void prv_save_sessions(void) {
  if (!g_model.sessions_dirty) {
    return;
  }
  uint8_t *data = malloc(SESSIONS_PACKED_MAX);
  if (!data) {
    return;
  }
  int size = 0;
  for (int i = 0; i < g_model.session_count; i++) {
    const Session *s = &g_model.sessions[i];
    size_t id_len = strlen(s->id);
    size_t title_len = strlen(s->title);
    data[size] = s->flags;
    data[size + 1] = id_len;
    data[size + 2] = title_len;
    memcpy(data + size + SESSION_HEAD, s->id, id_len);
    memcpy(data + size + SESSION_HEAD + id_len, s->title, title_len);
    size += SESSION_HEAD + id_len + title_len;
  }
  // The size goes last: without it there is no saved list, so a half-written one is never read.
  persist_delete(PERSIST_SESSIONS_SIZE);
  bool ok = size > 0;
  for (int at = 0, key = PERSIST_SESSIONS; ok && at < size; at += PERSIST_DATA_MAX_LENGTH, key++) {
    int part = size - at < PERSIST_DATA_MAX_LENGTH ? size - at : PERSIST_DATA_MAX_LENGTH;
    ok = persist_write_data(key, data + at, part) == part;
  }
  if (ok) {
    persist_write_int(PERSIST_SESSIONS_SIZE, size);
  }
  free(data);
  g_model.sessions_dirty = false;
}
#endif

void model_init(void) {
  memset(&g_model, 0, sizeof(g_model));
  g_model.conn = CONN_OFFLINE;
  strncpy(g_model.conn_detail, "Connecting...", DETAIL_LEN - 1);
  if (persist_exists(PERSIST_OLD_INCLUDE_TELEGRAM)) {
    persist_delete(PERSIST_OLD_INCLUDE_TELEGRAM);
  }
  if (persist_exists(PERSIST_QUICK_LAUNCH)) {
    g_model.quick_launch = persist_read_int(PERSIST_QUICK_LAUNCH) % QUICK_COUNT;
  }
  g_model.pet_home = persist_exists(PERSIST_PET_HOME) && persist_read_bool(PERSIST_PET_HOME);
  if (persist_exists(PERSIST_OPEN_SESSION)) {
    persist_read_string(PERSIST_OPEN_SESSION, g_model.open_session_id, SESSION_ID_LEN);
  }
#if defined(SESSION_LIST_ENABLED)
  prv_load_sessions();
#endif
}

void model_save_prefs(void) {
  persist_write_int(PERSIST_QUICK_LAUNCH, g_model.quick_launch);
  persist_write_bool(PERSIST_PET_HOME, g_model.pet_home);
  if (g_model.open_session_id[0]) {
    persist_write_string(PERSIST_OPEN_SESSION, g_model.open_session_id);
  } else {
    persist_delete(PERSIST_OPEN_SESSION);
  }
}

void model_truncate_messages(int count) {
  for (int i = count; i < MAX_MESSAGES; i++) {
    free(g_model.messages[i].text);
    g_model.messages[i].text = NULL;
    g_model.messages[i].id[0] = '\0';
  }
  if (g_model.message_count > count) {
    g_model.message_count = count;
  }
}

void model_clear_messages(void) {
  model_truncate_messages(0);
}

static char *prv_dup(const char *text, size_t max) {
  if (!text || !text[0]) {
    return NULL;
  }
  size_t len = strlen(text);
  if (len > max) {
    len = max;
    while (len > 0 && ((uint8_t)text[len] & 0xC0) == 0x80) {
      len--; // never split a UTF-8 character
    }
  }
  char *copy = malloc(len + 1);
  if (copy) {
    memcpy(copy, text, len);
    copy[len] = '\0';
  }
  return copy;
}

void model_set_outgoing(const char *text) {
  free(g_model.outgoing);
  g_model.outgoing = prv_dup(text, TEXT_BUDGET);
}

void model_set_stream(const char *text) {
  free(g_model.stream);
  g_model.stream = prv_dup(text, TEXT_BUDGET);
}

void model_clear_pending(void) {
  model_set_outgoing(NULL);
  model_set_stream(NULL);
}

void model_deinit(void) {
  model_save_prefs();
#if defined(SESSION_LIST_ENABLED)
  prv_save_sessions();
  prv_drop_staged();
#endif
  model_clear_messages();
  model_clear_pending();
}

void model_set_message(int index, const char *id, uint8_t role, uint8_t flags, const char *text) {
  if (index < 0 || index >= MAX_MESSAGES) {
    return;
  }
  Message *m = &g_model.messages[index];
  strncpy(m->id, id ? id : "", MESSAGE_ID_LEN - 1);
  m->id[MESSAGE_ID_LEN - 1] = '\0';
  m->role = role;
  m->flags = flags;
  free(m->text);
  m->text = NULL;
  size_t len = text ? strlen(text) : 0;
  if (len > TEXT_BUDGET) {
    len = TEXT_BUDGET;
  }
  m->text = malloc(len + 1);
  if (m->text) {
    memcpy(m->text, text ? text : "", len);
    m->text[len] = '\0';
  }
  if (index + 1 > g_model.message_count) {
    g_model.message_count = index + 1;
  }
}

const Session *model_find_session(const char *id) {
  for (int i = 0; i < g_model.session_count; i++) {
    if (strcmp(g_model.sessions[i].id, id) == 0) {
      return &g_model.sessions[i];
    }
  }
  return NULL;
}
