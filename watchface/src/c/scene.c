#include "scene.h"
#include "pet.h"

static GFont s_pixel;

// ---------------------------------------------------------------------------
// The sky, by the time of day

typedef struct {
  GColor top, low, hill, ground, dark, tuft;
  bool night;
} Sky;

static Sky prv_sky(int hour) {
#if defined(PBL_COLOR)
  if (hour < 6 || hour >= 20) {
    return (Sky) { GColorOxfordBlue, GColorDukeBlue, GColorOxfordBlue, GColorMidnightGreen,
                   GColorBlack, GColorTiffanyBlue, true };
  }
  if (hour < 9) {
    return (Sky) { GColorPictonBlue, GColorMelon, GColorMayGreen, GColorJaegerGreen,
                   GColorDarkGreen, GColorScreaminGreen, false };
  }
  if (hour < 17) {
    return (Sky) { GColorPictonBlue, GColorCeleste, GColorMayGreen, GColorJaegerGreen,
                   GColorDarkGreen, GColorScreaminGreen, false };
  }
  return (Sky) { GColorImperialPurple, GColorOrange, GColorBulgarianRose, GColorDarkGreen,
                 GColorBlack, GColorJaegerGreen, false };
#else
  // Black and white: always a night sky, so the time and the pet stand out.
  (void)hour;
  return (Sky) { GColorBlack, GColorBlack, GColorDarkGray, GColorLightGray, GColorBlack,
                 GColorWhite, true };
#endif
}

static void prv_fill(GContext *ctx, GColor c, int x, int y, int w, int h) {
  graphics_context_set_fill_color(ctx, c);
  graphics_fill_rect(ctx, GRect(x, y, w, h), 0, GCornerNone);
}

static const uint8_t STARS[][2] = {
  { 12, 30 }, { 40, 14 }, { 70, 40 }, { 101, 22 }, { 130, 36 }, { 24, 60 },
  { 118, 64 }, { 86, 8 }, { 150, 50 }, { 170, 30 }, { 56, 70 }, { 190, 64 }, { 230, 40 }, { 210, 20 },
};

static void prv_draw_land(GContext *ctx, GRect b, int hz, const struct tm *t) {
  int w = b.size.w;
  int h = b.size.h;
  Sky sky = prv_sky(t->tm_hour);
  int band = hz * 62 / 100;
  prv_fill(ctx, sky.top, 0, 0, w, band);
  prv_fill(ctx, sky.low, 0, band, w, hz - band);

  if (sky.night) {
    graphics_context_set_fill_color(ctx, GColorWhite);
    for (unsigned i = 0; i < ARRAY_LENGTH(STARS); i++) {
      if (STARS[i][0] < w && STARS[i][1] < band) {
        graphics_fill_rect(ctx, GRect(STARS[i][0], STARS[i][1] + PBL_IF_ROUND_ELSE(14, 0), 1, 1), 0, GCornerNone);
      }
    }
    // A crescent moon low in the sky.
    int mx = w * PBL_IF_ROUND_ELSE(24, 12) / 100;
    int my = band - 16;
    graphics_context_set_fill_color(ctx, PBL_IF_COLOR_ELSE(GColorPastelYellow, GColorWhite));
    graphics_fill_circle(ctx, GPoint(mx + 6, my + 6), 6);
    graphics_context_set_fill_color(ctx, sky.top);
    graphics_fill_circle(ctx, GPoint(mx + 10, my + 3), 6);
  } else {
    // The sun climbs from the left in the morning and sets on the right.
    int minutes = t->tm_hour * 60 + t->tm_min - 6 * 60;
    int span = 14 * 60;
    if (minutes < 0) minutes = 0;
    if (minutes > span) minutes = span;
    int32_t arc = sin_lookup(TRIG_MAX_ANGLE / 2 * minutes / span);
    int sx = 14 + (w - 38) * minutes / span;
    int sy = hz - 18 - (int)(arc * (hz / 5) / TRIG_MAX_RATIO);
    GColor sun = PBL_IF_COLOR_ELSE(GColorIcterine, GColorWhite);
    prv_fill(ctx, sun, sx, sy, 12, 12);
    prv_fill(ctx, sun, sx + 2, sy - 2, 8, 16);
    prv_fill(ctx, sun, sx - 2, sy + 2, 16, 8);
  }

  // Rolling hills on the horizon.
  graphics_context_set_fill_color(ctx, sky.hill);
  for (int x = 0; x < w; x += 2) {
    int32_t a = (int32_t)TRIG_MAX_ANGLE * 8 * x / (w * 10) + TRIG_MAX_ANGLE / 10;
    int y = hz - 6 - (int)(6 * sin_lookup(a) / TRIG_MAX_RATIO);
    graphics_fill_rect(ctx, GRect(x, y, 2, hz - y), 0, GCornerNone);
  }

  // The ground, with tufts of grass.
  int dark = h / 20;
  prv_fill(ctx, sky.ground, 0, hz, w, h - hz);
  prv_fill(ctx, sky.dark, 0, h - dark, w, dark);
  graphics_context_set_fill_color(ctx, sky.tuft);
  for (int x = 5; x < w; x += 13) {
    int dy = x % 3;
    graphics_fill_rect(ctx, GRect(x, hz + 3 + dy, 1, 2), 0, GCornerNone);
    graphics_fill_rect(ctx, GRect(x + 1, hz + 2 + dy, 1, 3), 0, GCornerNone);
  }
}

// ---------------------------------------------------------------------------
// Big pixel digits, 5 x 7, with a black outline so they read on any sky

static const uint8_t DIGITS[10][7] = {
  { 0x0E, 0x11, 0x11, 0x11, 0x11, 0x11, 0x0E }, { 0x04, 0x0C, 0x04, 0x04, 0x04, 0x04, 0x0E },
  { 0x0E, 0x11, 0x01, 0x02, 0x04, 0x08, 0x1F }, { 0x0E, 0x11, 0x01, 0x06, 0x01, 0x11, 0x0E },
  { 0x02, 0x06, 0x0A, 0x12, 0x1F, 0x02, 0x02 }, { 0x1F, 0x10, 0x1E, 0x01, 0x01, 0x11, 0x0E },
  { 0x0E, 0x10, 0x10, 0x1E, 0x11, 0x11, 0x0E }, { 0x1F, 0x01, 0x02, 0x04, 0x08, 0x08, 0x08 },
  { 0x0E, 0x11, 0x11, 0x0E, 0x11, 0x11, 0x0E }, { 0x0E, 0x11, 0x11, 0x0F, 0x01, 0x01, 0x0E },
};

static int prv_time_width(const char *s, int sc) {
  int w = 0;
  for (const char *c = s; *c; c++) {
    w += (*c == ':' ? 1 : 5) * sc + sc;
  }
  return w - sc;
}

static void prv_time_at(GContext *ctx, const char *s, int x, int y, int sc) {
  for (const char *c = s; *c; c++) {
    if (*c == ':') {
      graphics_fill_rect(ctx, GRect(x, y + 2 * sc, sc, sc), 0, GCornerNone);
      graphics_fill_rect(ctx, GRect(x, y + 4 * sc, sc, sc), 0, GCornerNone);
      x += 2 * sc;
      continue;
    }
    const uint8_t *rows = DIGITS[(*c - '0') % 10];
    for (int r = 0; r < 7; r++) {
      for (int i = 0; i < 5; i++) {
        if (rows[r] & (0x10 >> i)) {
          graphics_fill_rect(ctx, GRect(x + i * sc, y + r * sc, sc, sc), 0, GCornerNone);
        }
      }
    }
    x += 6 * sc;
  }
}

static void prv_time(GContext *ctx, const char *s, int cx, int y, int sc) {
  int x = cx - prv_time_width(s, sc) / 2;
  static const int8_t ring[5][2] = { { -1, 0 }, { 1, 0 }, { 0, -1 }, { 0, 1 }, { 1, 1 } };
  graphics_context_set_fill_color(ctx, GColorBlack);
  for (int i = 0; i < 5; i++) {
    prv_time_at(ctx, s, x + ring[i][0], y + ring[i][1], sc);
  }
  graphics_context_set_fill_color(ctx, GColorWhite);
  prv_time_at(ctx, s, x, y, sc);
}

// Pixel caps with a drop shadow, centred on cx.
static void prv_caption(GContext *ctx, const char *s, int cx, int y, int w) {
  GRect r = GRect(cx - w / 2, y, w, 12);
  graphics_context_set_text_color(ctx, GColorBlack);
  graphics_draw_text(ctx, s, s_pixel, GRect(r.origin.x + 1, r.origin.y + 1, w, 12), GTextOverflowModeTrailingEllipsis, GTextAlignmentCenter, NULL);
  graphics_context_set_text_color(ctx, GColorWhite);
  graphics_draw_text(ctx, s, s_pixel, r, GTextOverflowModeTrailingEllipsis, GTextAlignmentCenter, NULL);
}

// ---------------------------------------------------------------------------
// Props

static void prv_envelope(GContext *ctx, int x, int y) {
  prv_fill(ctx, GColorBlack, x - 1, y - 1, 13, 10);
  prv_fill(ctx, GColorWhite, x, y, 11, 8);
  graphics_context_set_stroke_color(ctx, PBL_IF_COLOR_ELSE(GColorDarkGray, GColorBlack));
  graphics_draw_rect(ctx, GRect(x, y, 11, 8));
  graphics_draw_line(ctx, GPoint(x, y), GPoint(x + 5, y + 4));
  graphics_draw_line(ctx, GPoint(x + 10, y), GPoint(x + 5, y + 4));
}

static void prv_mailbox(GContext *ctx, int x, int foot, int unread) {
  int y = foot - 30;
  prv_fill(ctx, PBL_IF_COLOR_ELSE(GColorWindsorTan, GColorWhite), x + 6, y + 10, 3, foot - y - 10);
  prv_fill(ctx, PBL_IF_COLOR_ELSE(GColorLightGray, GColorWhite), x, y, 15, 11);
  prv_fill(ctx, PBL_IF_COLOR_ELSE(GColorDarkGray, GColorBlack), x, y + 10, 15, 1);
  GColor flag = PBL_IF_COLOR_ELSE(GColorRed, GColorWhite);
  if (unread > 0) {
    prv_fill(ctx, GColorBlack, x + 14, y - 7, 2, 9);
    prv_fill(ctx, flag, x + 16, y - 7, 5, 4);
    char n[4];
    snprintf(n, sizeof(n), "%d", unread > 99 ? 99 : unread);
    graphics_context_set_text_color(ctx, GColorBlack);
    graphics_draw_text(ctx, n, s_pixel, GRect(x, y, 15, 10), GTextOverflowModeFill, GTextAlignmentCenter, NULL);
  } else {
    prv_fill(ctx, PBL_IF_COLOR_ELSE(GColorDarkGray, GColorBlack), x + 2, y + 3, 6, 5);
    prv_fill(ctx, flag, x + 14, y + 3, 7, 2);
  }
}

static void prv_cloud(GContext *ctx, int cx, int y, bool moving) {
  GColor c = PBL_IF_COLOR_ELSE(GColorLightGray, GColorWhite);
  prv_fill(ctx, c, cx - 13, y + 4, 26, 7);
  prv_fill(ctx, c, cx - 9, y, 10, 6);
  prv_fill(ctx, c, cx - 1, y + 2, 9, 5);
  graphics_context_set_fill_color(ctx, PBL_IF_COLOR_ELSE(GColorPictonBlue, GColorWhite));
  int phase = moving ? (int)(face_now() / 120) : 0;
  for (int i = 0; i < 4; i++) {
    int dy = (phase + i * 3) % 9;
    graphics_fill_rect(ctx, GRect(cx - 10 + i * 6, y + 13 + dy, 1, 3), 0, GCornerNone);
  }
}

// ---------------------------------------------------------------------------
// The note (a reply) and the sign (a question)

static bool prv_card_showing(void) {
  if (!g_face.news.text[0]) {
    return false;
  }
  if (g_face.news.flags & FACE_FLAG_APPROVAL) {
    return true;
  }
  uint32_t now = face_now();
  if (g_face.letter_at && now < g_face.letter_at + LETTER_MS) {
    return false; // still in the post
  }
  return now < g_face.card_until;
}

uint32_t scene_next_change(void) {
  uint32_t now = face_now();
  if (g_face.letter_at && now < g_face.letter_at + LETTER_MS) {
    return now + 60; // the letter is flying
  }
  if (!(g_face.news.flags & FACE_FLAG_APPROVAL) && now < g_face.card_until) {
    return g_face.card_until;
  }
  return 0;
}

static void prv_card(GContext *ctx, GRect b, int top) {
  const News *n = &g_face.news;
  bool sign = n->flags & FACE_FLAG_APPROVAL;
  int pad = PBL_IF_ROUND_ELSE(b.size.w * 15 / 100, 8);
  int w = b.size.w - 2 * pad;
  GFont body = fonts_get_system_font(IF_LARGE_ELSE(FONT_KEY_GOTHIC_18_BOLD, FONT_KEY_GOTHIC_14_BOLD));
  int lh = IF_LARGE_ELSE(20, 15);
  int lines = sign ? 2 : 3;
  GTextAlignment align = PBL_IF_ROUND_ELSE(GTextAlignmentCenter, GTextAlignmentLeft);
  GRect text_box = GRect(pad + 5, 0, w - 10, lh * lines + 4);
  GSize used = graphics_text_layout_get_content_size(n->text, body, text_box, GTextOverflowModeTrailingEllipsis, align);
  int text_h = used.h < lh ? lh : (used.h > text_box.size.h ? text_box.size.h : used.h);
  int h = 4 + 10 + text_h + 4 + (sign ? 11 : 0);

  GColor bg = sign ? PBL_IF_COLOR_ELSE(GColorWindsorTan, GColorBlack) : GColorWhite;
  GColor fg = sign ? GColorWhite : GColorBlack;
  prv_fill(ctx, GColorBlack, pad + 2, top + 2, w, h);
  prv_fill(ctx, bg, pad, top, w, h);
  if (sign) {
    prv_fill(ctx, PBL_IF_COLOR_ELSE(GColorRajah, GColorWhite), pad, top, w, 1);
    graphics_context_set_stroke_color(ctx, GColorWhite);
    PBL_IF_BW_ELSE(graphics_draw_rect(ctx, GRect(pad, top, w, h)), (void)0);
    prv_fill(ctx, PBL_IF_COLOR_ELSE(GColorBulgarianRose, GColorWhite), b.size.w / 2 - 1, top + h, 3, 4);
  }

  // The kind of news in pixel caps, then where it came from.
  const char *tag = sign ? "NEEDS YOU" : (n->flags & FACE_FLAG_FAILED) ? "FAILED" : (n->flags & FACE_FLAG_AUDIO) ? "AUDIO" : "REPLY";
  GColor tag_c = sign ? PBL_IF_COLOR_ELSE(GColorIcterine, GColorWhite)
               : (n->flags & FACE_FLAG_FAILED) ? PBL_IF_COLOR_ELSE(GColorDarkCandyAppleRed, GColorBlack)
               : (n->flags & FACE_FLAG_AUDIO) ? PBL_IF_COLOR_ELSE(GColorPurple, GColorBlack)
               : PBL_IF_COLOR_ELSE(GColorDarkGray, GColorBlack);
  int y = top + 4;
  GRect head = GRect(pad + 5, y - 1, w - 10, 12);
#if defined(PBL_ROUND)
  graphics_context_set_text_color(ctx, tag_c);
  graphics_draw_text(ctx, tag, s_pixel, head, GTextOverflowModeFill, GTextAlignmentCenter, NULL);
#else
  graphics_context_set_text_color(ctx, tag_c);
  graphics_draw_text(ctx, tag, s_pixel, head, GTextOverflowModeFill, GTextAlignmentLeft, NULL);
  GSize tag_size = graphics_text_layout_get_content_size(tag, s_pixel, head, GTextOverflowModeFill, GTextAlignmentLeft);
  if (n->title[0] && !sign) {
    GRect from = GRect(head.origin.x + tag_size.w + 5, y - 5, head.size.w - tag_size.w - 5, 16);
    graphics_context_set_text_color(ctx, PBL_IF_COLOR_ELSE(GColorDarkGray, GColorBlack));
    graphics_draw_text(ctx, n->title, fonts_get_system_font(FONT_KEY_GOTHIC_14), from, GTextOverflowModeTrailingEllipsis, GTextAlignmentLeft, NULL);
  }
#endif
  y += 10;
  graphics_context_set_text_color(ctx, fg);
  graphics_draw_text(ctx, n->text, body, GRect(text_box.origin.x, y - 3, text_box.size.w, text_h + 2), GTextOverflowModeTrailingEllipsis, align, NULL);
  if (sign) {
    graphics_context_set_text_color(ctx, PBL_IF_COLOR_ELSE(GColorIcterine, GColorWhite));
    graphics_draw_text(ctx, "ANSWER IN WRISTBOUND", s_pixel, GRect(pad + 5, y + text_h + 1, w - 10, 12), GTextOverflowModeTrailingEllipsis, align, NULL);
  }
}

// ---------------------------------------------------------------------------

void scene_draw(GContext *ctx, GRect b) {
  time_t now_s = time(NULL);
  struct tm *t = localtime(&now_s);
  int w = b.size.w;
  int h = b.size.h;
  int hz = h * PBL_IF_ROUND_ELSE(70, 72) / 100;
  prv_draw_land(ctx, b, hz, t);

  char hhmm[8];
  strftime(hhmm, sizeof(hhmm), clock_is_24h_style() ? "%H:%M" : "%I:%M", t);
  if (!clock_is_24h_style() && hhmm[0] == '0') {
    memmove(hhmm, hhmm + 1, strlen(hhmm));
  }
  char date[20];
  if (g_face.phone) {
    strftime(date, sizeof(date), "%a %d %b", t);
    for (char *c = date; *c; c++) {
      if (*c >= 'a' && *c <= 'z') *c -= 32;
    }
  } else {
    strncpy(date, "NO PHONE", sizeof(date));
  }

  bool card = prv_card_showing();
  int sc = IF_LARGE_ELSE(5, 4);
  int ty = PBL_IF_ROUND_ELSE(h * 12 / 100, 8);
  if (card) {
    // The note needs the sky: the time steps down to one line of pixel caps.
    char line[32];
    snprintf(line, sizeof(line), "%s  %s", hhmm, date);
    prv_caption(ctx, line, w / 2, PBL_IF_ROUND_ELSE(h * 9 / 100, 4), w);
  } else {
    prv_time(ctx, hhmm, w / 2, ty, sc);
    prv_caption(ctx, date, w / 2, ty + 7 * sc + 4, w);
  }

  // The pet stands left of centre, the mailbox beside it.
  int px = w * 42 / 100;
  int foot = hz + h * 8 / 100;
  PetState st = pet_state();
  int drawn = pet_draw(ctx, GPoint(px, foot));
  int mx = px + pet_box() + 6;
  prv_mailbox(ctx, mx, foot, g_face.news.unread);

  // A letter flying in to the mailbox.
  uint32_t now = face_now();
  if (g_face.letter_at && now < g_face.letter_at + LETTER_MS) {
    int p = (int)(now - g_face.letter_at) * 100 / LETTER_MS;
    int ex = w + 4 - (w + 4 - mx) * p / 100;
    int ey = foot - 30 - (int)(30 * sin_lookup(TRIG_MAX_ANGLE / 2 * p / 100) / TRIG_MAX_RATIO);
    prv_envelope(ctx, ex, ey);
  }

  // Rain on the pet while something has failed (behind the note, which matters more).
  if (st == PET_FAILED) {
    int head = foot - (drawn ? drawn : pet_box() * 2);
    prv_cloud(ctx, px, head - 22, pet_moving());
  }

  if (card) {
    prv_card(ctx, b, PBL_IF_ROUND_ELSE(h * 17 / 100, 17));
  }
}

void scene_init(void) {
  s_pixel = fonts_load_custom_font(resource_get_handle(RESOURCE_ID_FONT_PIXEL_8));
}

void scene_deinit(void) {
  fonts_unload_custom_font(s_pixel);
}
