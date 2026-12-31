/*
 * What earbuds and headphones say about their batteries. It only listens: besides the greeting that AirPods wait for, nothing is sent.
 *
 *   near  AirPods and Beats tell everybody around them, in steps of 10 %. Apple's company number is 0x004C, the message has type 7.
 *   aap   The same devices tell a PC they are connected to, to the percent. Notes: github.com/kavishdevar/librepods, docs.
 *   fast  Google's Fast Pair, which many makers have: developers.google.com/nearby/fast-pair/specifications/extensions/messagestream
 *
 * Every line on the output is JSON. l, r, c and s are left, right, case and "one battery for all", -1 when it isn't known.
 */
#include <stdint.h>
#include <stdio.h>
#include <string.h>

struct cells { int l, r, c, s; int lc, rc, cc, sc; };
static const struct cells NOTHING = { -1, -1, -1, -1, 0, 0, 0, 0 };
static int any(const struct cells *b) { return b->l >= 0 || b->r >= 0 || b->c >= 0 || b->s >= 0; }

static void say(const char *how, int model, int rssi, const struct cells *b) {
  printf("{\"how\":\"%s\",\"model\":%d,\"rssi\":%d,\"l\":%d,\"r\":%d,\"c\":%d,\"s\":%d,\"lc\":%d,\"rc\":%d,\"cc\":%d,\"sc\":%d}\n", how, model, rssi, b->l, b->r, b->c, b->s, b->lc, b->rc, b->cc, b->sc);
  fflush(stdout);
}

/* Over-ear headphones, neckbands and one speaker: a single battery, and no case that tells. */
static int one_battery(int model) {
  static const int LIST[] = { 0x200A, 0x201F, 0x202D, 0x2003, 0x2005, 0x2006, 0x2009, 0x200C, 0x200D, 0x2010, 0x2017, 0x2025, 0x201A };
  for (unsigned i = 0; i < sizeof LIST / sizeof *LIST; i++) if (LIST[i] == model) return 1;
  return 0;
}
static int tens(int n) { return n <= 10 ? n * 10 : -1; }

/* Apple's part of an announcement, without the company number. Gives the model, or 0. */
static int near_by(const uint8_t *d, size_t n, struct cells *b) {
  for (size_t i = 0; i + 2 <= n && i + 2 + d[i + 1] <= n; i += 2 + d[i + 1]) {
    const uint8_t *m = d + i + 2;
    /* The first byte is 1 while they are in use. While they wait to be paired, the rest means something else. */
    if (d[i] != 7 || d[i + 1] != 25 || m[0] != 1) continue;
    int model = m[1] | m[2] << 8, low = m[4] & 15, high = m[4] >> 4, power = m[5] >> 4, left = (m[3] & 0x20) != 0;
    if ((model & 0xFF00) != 0x2000) continue;
    *b = NOTHING;
    if (one_battery(model)) {
      int other = !low && high >= 1 && high <= 10;
      b->s = tens(other ? high : low); b->sc = (power & (other ? 2 : 1)) != 0;
    } else {
      /* The one that speaks comes first, and a bit says which one that is. */
      b->l = tens(left ? low : high); b->r = tens(left ? high : low); b->c = tens(m[5] & 15);
      b->lc = b->l >= 0 && (power & (left ? 1 : 2)); b->rc = b->r >= 0 && (power & (left ? 2 : 1)); b->cc = b->c >= 0 && (power & 4);
    }
    return any(b) ? model : 0;
  }
  return 0;
}

/* One packet of a connected device. Parts that it leaves out keep their last value. */
static int aap(const uint8_t *d, size_t n, struct cells *b) {
  if (n < 7 || memcmp(d, "\4\0\4\0\4\0", 6) || d[6] < 1 || d[6] > 4 || n < 7 + 5u * d[6]) return 0;
  int got = 0;
  for (int i = 0; i < d[6]; i++) {
    const uint8_t *p = d + 7 + 5 * i;
    int level = p[2], state = p[3], charging = state == 1 || state == 5;
    if (state == 4 || level > 100 || (!state && !level)) continue; /* away, or not measured yet */
    got = 1;
    if (p[0] == 1) { b->s = level; b->sc = charging; }
    else if (p[0] == 2) { b->r = level; b->rc = charging; }
    else if (p[0] == 4) { b->l = level; b->lc = charging; }
    else if (p[0] == 8) { b->c = level; b->cc = charging; }
  }
  return got;
}

/* Messages follow each other: group, number, length, content. Gives the bytes that were used up. */
static size_t fast(const uint8_t *d, size_t n, struct cells *b, int *got) {
  size_t at = 0;
  while (n - at >= 4) {
    size_t len = (size_t)d[at + 2] << 8 | d[at + 3];
    if (n - at - 4 < len) break;
    const uint8_t *m = d + at + 4;
    if (d[at] == 3 && d[at + 1] == 3 && (len == 1 || len == 3)) {
      #define PART(x, level, on) level = (x & 127) <= 100 ? (x & 127) : -1; on = level >= 0 && (x & 128)
      *b = NOTHING;
      if (len == 1) { PART(m[0], b->s, b->sc); } else { PART(m[0], b->l, b->lc); PART(m[1], b->r, b->rc); PART(m[2], b->c, b->cc); }
      *got = any(b);
    }
    at += 4 + len;
  }
  return at;
}

/* For the tests: read one message given as text. */
static int decode(const char *how, const char *hex) {
  uint8_t d[1024]; size_t n = 0; unsigned x; struct cells b = NOTHING; int got = 0, model = 0;
  while (n < sizeof d && sscanf(hex + 2 * n, "%2x", &x) == 1) d[n++] = (uint8_t)x;
  if (!strcmp(how, "near")) got = model = near_by(d, n, &b); else if (!strcmp(how, "aap")) got = aap(d, n, &b); else fast(d, n, &b, &got);
  if (got) say(how, model, 0, &b); else puts("null");
  return 0;
}
