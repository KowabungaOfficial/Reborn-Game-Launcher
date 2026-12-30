/* The part of rcheevos (github.com/RetroAchievements/rcheevos, MIT) that recognizes games, made ready for WebAssembly.
 * The launcher provides the files: see src/main/retro/hash.ts. Built by scripts/rahash.sh. */
#include <stdlib.h>
#include <string.h>
#include "rc_hash.h"

#define JS(name) __attribute__((import_module("js"), import_name(name)))
JS("open") int js_open(const char* path);
JS("size") double js_size(int file);
JS("read") int js_read(int file, double at, void* to, int len);
JS("close") void js_close(int file);

typedef struct { int file; int64_t at; int64_t size; } open_file;

static void* f_open(const char* path) {
  int file = js_open(path);
  open_file* f;
  if (file < 0 || !(f = malloc(sizeof(*f)))) return NULL;
  f->file = file; f->at = 0; f->size = (int64_t)js_size(file);
  return f;
}
static void f_seek(void* h, int64_t offset, int origin) { open_file* f = h; f->at = origin == 0 ? offset : origin == 1 ? f->at + offset : f->size + offset; }
static int64_t f_tell(void* h) { return ((open_file*)h)->at; }
static size_t f_read(void* h, void* to, size_t len) { open_file* f = h; int n = js_read(f->file, (double)f->at, to, (int)len); f->at += n; return (size_t)n; }
static void f_close(void* h) { js_close(((open_file*)h)->file); free(h); }

__attribute__((export_name("room"))) void* room(int len) { return malloc((size_t)len); }
__attribute__((export_name("drop"))) void drop(void* p) { free(p); }

__attribute__((export_name("hash"))) int hash(int console, const char* path, char* out) {
  static const rc_hash_filereader_t reader = { f_open, f_seek, f_tell, f_read, f_close };
  rc_hash_iterator_t it;
  int ok;
  rc_hash_initialize_iterator(&it, path, NULL, 0);
  it.callbacks.filereader = reader;
  rc_hash_get_default_cdreader(&it.callbacks.cdreader);
  ok = rc_hash_generate(out, (uint32_t)console, &it);
  rc_hash_destroy_iterator(&it);
  return ok;
}
