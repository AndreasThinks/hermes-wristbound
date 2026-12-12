#pragma once

#include "face.h"

// Your Hermes pet, as frames the phone draws for this watch (docs/PROTOCOL.md, "Pet animations"):
// stored at half size and drawn with every pixel doubled. The face keeps the current animation,
// idle and jump, and pulls whatever is missing one at a time.

void pet_init(void);
void pet_deinit(void);

// The frame size this face asks for (before doubling), bits per pixel, and the largest animation.
uint8_t pet_box(void);
uint8_t pet_bits(void);
uint16_t pet_max_bytes(void);

void pet_on_state(uint8_t state, uint8_t flags, const char *revision);
void pet_on_data(uint8_t state, uint32_t offset, uint32_t total, const uint8_t *data, uint16_t length);
// The link to the phone came back, or the pull went missing: ask again for what is missing.
void pet_retry(void);

PetState pet_state(void);
bool pet_moving(void);
// A wrist flick: one jump, then a few loops of what it is doing.
void pet_shake(void);

// Draw the pet with its feet on `foot` (centre bottom). Returns the drawn height, 0 for none.
int pet_draw(GContext *ctx, GPoint foot);
