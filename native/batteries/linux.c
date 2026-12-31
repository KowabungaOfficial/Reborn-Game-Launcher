/*
 * Linux: asks connected earbuds for their batteries. See read.h.
 *   rgl-batteries aap <address>    AirPods and Beats
 *   rgl-batteries fast <address>   earbuds and headphones with Google's Fast Pair
 * It ends when its input is closed, so it never stays behind without the launcher.
 */
#define _GNU_SOURCE
#include "read.h"
#include <errno.h>
#include <poll.h>
#include <sys/socket.h>
#include <sys/time.h>
#include <unistd.h>

/* From the kernel's bluetooth/l2cap.h and rfcomm.h. */
struct l2 { sa_family_t family; uint16_t psm; uint8_t to[6]; uint16_t cid; uint8_t type; };
struct rc { sa_family_t family; uint8_t to[6]; uint8_t channel; };
enum { L2CAP = 0, RFCOMM = 3 };

static int address(const char *s, uint8_t *to) {
  unsigned a[6];
  if (sscanf(s, "%2x:%2x:%2x:%2x:%2x:%2x", a, a + 1, a + 2, a + 3, a + 4, a + 5) != 6) return 0;
  for (int i = 0; i < 6; i++) to[i] = (uint8_t)a[5 - i];
  return 1;
}
static int patient(int s) { struct timeval t = { 8, 0 }; setsockopt(s, SOL_SOCKET, SO_SNDTIMEO, &t, sizeof t); return s; }
static int l2cap(const uint8_t *to, int psm) {
  struct l2 a = { AF_BLUETOOTH, (uint16_t)psm, { 0 }, 0, 0 };
  int s = patient(socket(AF_BLUETOOTH, SOCK_SEQPACKET | SOCK_CLOEXEC, L2CAP));
  memcpy(a.to, to, 6);
  if (s >= 0 && connect(s, (struct sockaddr *)&a, sizeof a)) { close(s); return -1; }
  return s;
}
/* The answer, or 0 after a while, or -1 when either side is gone. */
static ssize_t wait_for(int s, uint8_t *d, size_t n, int ms) {
  struct pollfd p[2] = { { s, POLLIN, 0 }, { 0, POLLIN, 0 } };
  for (;;) {
    int r = poll(p, 2, ms);
    if (r < 0 && errno == EINTR) continue;
    if (r <= 0) return 0;
    if (p[1].revents) { char c[64]; if (read(0, c, sizeof c) <= 0) return -1; }
    if (p[0].revents) { ssize_t k = recv(s, d, n, 0); return k > 0 ? k : -1; }
  }
}

/* Asks the device which channel the service has. */
static int channel(const uint8_t *to) {
  static const uint8_t ASK[] = { 6, 0, 1, 0, 28, 0x35, 17, 0x1C, 0xdf, 0x21, 0xfe, 0x2c, 0x25, 0x15, 0x4f, 0xdb, 0x88, 0x86, 0xf1, 0x2c, 0x4d, 0x67, 0x92, 0x7c, 2, 0, 0x35, 3, 0x09, 0, 4, 0 };
  uint8_t d[1024]; ssize_t n; int s = l2cap(to, 1), found = 0;
  if (s < 0) return -1;
  if (send(s, ASK, sizeof ASK, 0) == (ssize_t)sizeof ASK && (n = wait_for(s, d, sizeof d, 6000)) > 5 && d[0] == 7)
    for (ssize_t i = 5; i + 5 <= n; i++) if (!memcmp(d + i, "\x19\0\3\x08", 4)) { found = d[i + 4]; break; } /* RFCOMM, then its channel */
  close(s);
  return found;
}

int main(int n, char **v) {
  uint8_t to[6], d[2048]; struct cells b = NOTHING;
  if (n == 4 && !strcmp(v[1], "decode")) return decode(v[2], v[3]);
  if (n != 3 || !address(v[2], to)) return 2;
  if (!strcmp(v[1], "aap")) {
    static const uint8_t HELLO[16] = { 0, 0, 4, 0, 1, 0, 2 }, TELL[10] = { 4, 0, 4, 0, 15, 0, 255, 255, 255, 255 };
    int s = l2cap(to, 0x1001); ssize_t k;
    if (s < 0) return 3;
    if (send(s, HELLO, sizeof HELLO, 0) < 0) return 3;
    wait_for(s, d, sizeof d, 1500);
    if (send(s, TELL, sizeof TELL, 0) < 0) return 3;
    while ((k = wait_for(s, d, sizeof d, -1)) >= 0) if (k && aap(d, (size_t)k, &b)) say("aap", 0, 0, &b);
    return 0;
  }
  if (!strcmp(v[1], "fast")) {
    int c = channel(to), s, got; size_t have = 0; ssize_t k;
    if (c <= 0) return c ? 3 : 4;
    struct rc a = { AF_BLUETOOTH, { 0 }, (uint8_t)c };
    memcpy(a.to, to, 6);
    s = patient(socket(AF_BLUETOOTH, SOCK_STREAM | SOCK_CLOEXEC, RFCOMM));
    if (s < 0 || connect(s, (struct sockaddr *)&a, sizeof a)) return 3;
    while ((k = wait_for(s, d + have, sizeof d - have, -1)) >= 0) {
      size_t used = fast(d, have += (size_t)k, &b, (got = 0, &got));
      memmove(d, d + used, have -= used);
      if (have == sizeof d) have = 0;
      if (got) say("fast", 0, 0, &b);
    }
    return 0;
  }
  return 2;
}
