#pragma once

#include <pebble.h>

// The pet home screen: your Hermes pet, live and animated, in place of the Home menu, with the
// menu's four items on the buttons. Opt in from the phone app ("Home screen: Pet"); Home stays
// the menu when the setting is off or Hermes has no pet.
//
// The phone shrinks the pet's sprite sheet for this watch, works out what the pet is doing, and
// sends the state; the watch asks for each animation's frames when it needs them (PET_PULL) and
// keeps only what fits. Frames are stored at half size and drawn with every pixel doubled.
// Aplite has no room for it.
#if !defined(PBL_PLATFORM_APLITE)
#define PET_ENABLED 1
#endif

#if defined(PET_ENABLED)

typedef struct {
  void (*new_session)(void);   // Select
  void (*continue_last)(void); // Up
  void (*sessions)(void);      // Down
  void (*audio)(void);         // hold Down
  void (*refresh)(void);       // hold Select
} PetActions;

// `home` is the Home menu window: the pet shows over it, and only while it would be on top.
void pet_init(Window *home, PetActions actions);
void pet_deinit(void);

// From the phone.
void pet_on_state(uint8_t state, uint8_t flags, const char *revision);
void pet_on_data(uint8_t state, uint32_t offset, uint32_t total, const uint8_t *data, uint16_t length);

// Show or hide the pet to match the setting and whether there is a pet: call when either
// changes, and when Home comes back on top.
void pet_sync(void);
// Something the pet's labels show changed (connection, unread replies).
void pet_redraw(void);
// The pet window is showing over Home.
bool pet_showing(void);
// ...and is the top window.
bool pet_on_top(void);
// The pet is the home screen (chosen in the companion and Hermes has a pet), so no splash.
bool pet_wanted(void);

// For HELLO: the frame size this watch draws at half scale, bits per pixel, and the largest
// animation it takes.
uint8_t pet_box(void);
uint8_t pet_bits(void);
uint16_t pet_max_bytes(void);

#endif
