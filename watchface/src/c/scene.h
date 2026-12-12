#pragma once

#include "face.h"

void scene_init(void);
void scene_deinit(void);
void scene_draw(GContext *ctx, GRect bounds);
// When the picture next changes by itself (a letter landing, a note going away), in ms; 0 for never.
uint32_t scene_next_change(void);
