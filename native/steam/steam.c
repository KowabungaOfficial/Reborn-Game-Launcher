/* Answers a game that asks for Steam's client, for its achievements only.
 *
 * A game's own steam_api.dll loads the client that Windows' registry names. The launcher names this file there while a game
 * without a store runs, and marks that game's process with RGL_STEAM. Every other program is passed on to the real client.
 *
 * Whoever asks if a game, an add-on or a licence belongs to somebody gets a "no" here. This isn't made to run games that
 * need Steam: the launcher only uses it for games that it has already seen running without Steam.
 *
 * interfaces.h: the order and the sizes of the functions, one line for each version. See make.py. */
#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>

#ifdef _WIN64
#define THIS
#define ARCH "64"
#else
#define THIS __attribute__((thiscall))
#define ARCH ""
#endif
#define EXPORT __declspec(dllexport)
typedef unsigned char u8; typedef uint32_t u32; typedef uint64_t u64; typedef int32_t i32;

/* ------------------------------------------------------------ what the launcher says */

static wchar_t dir[700];
static char player[128], lang[32] = "english";
static u32 app;
static const u64 me = 0x0110000100000000ull + 0x52474c; /* the same on every PC, since some games name their save folder after it */
static CRITICAL_SECTION lock;

static FILE *open_in(const wchar_t *name, const wchar_t *mode) { wchar_t p[1100]; _snwprintf(p, 1099, L"%ls\\%ls", dir, name); p[1099] = 0; return _wfopen(p, mode); }
/* Writes a file next to the old one first, so that a crash never leaves half of it. */
static FILE *begin(const wchar_t *name) { wchar_t p[1100]; _snwprintf(p, 1099, L"%ls.new", name); p[1099] = 0; return open_in(p, L"wb"); }
static void done(FILE *f, const wchar_t *name) {
  wchar_t a[1100], b[1100];
  if (!f) return;
  fclose(f);
  _snwprintf(a, 1099, L"%ls\\%ls.new", dir, name); _snwprintf(b, 1099, L"%ls\\%ls", dir, name); a[1099] = b[1099] = 0;
  MoveFileExW(a, b, MOVEFILE_REPLACE_EXISTING);
}

/* ------------------------------------------------------------ achievements and stats */

typedef struct { char name[128]; char *title, *about; u8 hidden, on, fresh; u32 at; } Medal;
typedef struct { char name[128]; u8 real; union { i32 i; float f; } v; double sum, secs; } Stat;
static Medal *medals; static int nMedals; static Stat *stats; static int nStats;

static Medal *medal(const char *name, int make) {
  for (int i = 0; i < nMedals; i++) if (!_stricmp(medals[i].name, name)) return medals + i;
  if (!make || !*name || strlen(name) > 127 || nMedals > 4000) return NULL;
  Medal *m = realloc(medals, (nMedals + 1) * sizeof *m);
  if (!m) return NULL;
  medals = m; m += nMedals++; memset(m, 0, sizeof *m); strcpy(m->name, name);
  return m;
}
static Stat *stat(const char *name, int make) {
  for (int i = 0; i < nStats; i++) if (!_stricmp(stats[i].name, name)) return stats + i;
  if (!make || !*name || strlen(name) > 127 || nStats > 8000) return NULL;
  Stat *s = realloc(stats, (nStats + 1) * sizeof *s);
  if (!s) return NULL;
  stats = s; s += nStats++; memset(s, 0, sizeof *s); strcpy(s->name, name);
  return s;
}
static char *part(char **at) { char *s = *at, *e; if (!s) return ""; e = strpbrk(s, "\t\r\n"); if (e) { char c = *e; *e = 0; *at = c == '\t' ? e + 1 : NULL; } else *at = NULL; return s; }
static void load(void) {
  char line[4096], *p; FILE *f;
  if ((f = open_in(L"list.txt", L"rb"))) { while (fgets(line, sizeof line, f)) { p = line; Medal *m = medal(part(&p), 1); if (!m) continue; m->hidden = atoi(part(&p)) != 0; m->title = _strdup(part(&p)); m->about = _strdup(part(&p)); } fclose(f); }
  if ((f = open_in(L"unlocked.txt", L"rb"))) { while (fgets(line, sizeof line, f)) { p = line; Medal *m = medal(part(&p), 1); if (m) { m->on = 1; m->at = strtoul(part(&p), NULL, 10); } } fclose(f); }
  if ((f = open_in(L"stats.txt", L"rb"))) { while (fgets(line, sizeof line, f)) { p = line; Stat *s = stat(part(&p), 1); if (!s) continue; s->real = *part(&p) == 'f'; if (s->real) s->v.f = (float)atof(part(&p)); else s->v.i = atoi(part(&p)); s->sum = atof(part(&p)); s->secs = atof(part(&p)); } fclose(f); }
}
static void keep_medals(void) { FILE *f = begin(L"unlocked.txt"); if (f) for (int i = 0; i < nMedals; i++) if (medals[i].on) fprintf(f, "%s\t%u\n", medals[i].name, medals[i].at); done(f, L"unlocked.txt"); }
static void keep_stats(void) { FILE *f = begin(L"stats.txt"); if (f) for (int i = 0; i < nStats; i++) { Stat *s = stats + i; if (s->real) fprintf(f, "%s\tf\t%.9g\t%.17g\t%.17g\n", s->name, s->v.f, s->sum, s->secs); else fprintf(f, "%s\ti\t%d\n", s->name, s->v.i); } done(f, L"stats.txt"); }

/* ------------------------------------------------------------ messages to the game */

typedef struct { i32 user; i32 id; void *param; i32 size; } Msg;
typedef struct Node { struct Node *next; Msg m; u64 call; int failed; u8 data[1]; } Node;
static Node *first, *last, *given, *results; static u64 calls = 0x1000;

static Node *node(int id, const void *data, int size) { Node *n = calloc(1, sizeof *n + size); if (n) { n->m.user = 1; n->m.id = id; n->m.param = n->data; n->m.size = size; memcpy(n->data, data, size); } return n; }
static void post(int id, const void *data, int size) { Node *n = node(id, data, size); if (!n) return; if (last) last->next = n; else first = n; last = n; }
/* The answer to one question, which the game picks up later. */
static u64 answer(int id, const void *data, int size) {
  Node *n = node(id, data, size);
  if (!n) return 0;
  n->call = ++calls; n->next = results; results = n;
  struct { u64 call; i32 id; u32 size; } done = { n->call, id, (u32)size };
  post(703, &done, sizeof done);
  return n->call;
}
static u64 game_id(void) { return app; }
static void post_stats(void) { u8 d[24] = { 0 }; u64 g = game_id(); u32 ok = 1; memcpy(d, &g, 8); memcpy(d + 8, &ok, 4); memcpy(d + 12, &me, 8); post(1101, d, 24); }

/* The names that a game may look for in the client. */
static int bget(i32 pipe, Msg *m) { int r = 0; (void)pipe; EnterCriticalSection(&lock); if (given) { free(given); given = NULL; } if (first) { given = first; first = given->next; if (!first) last = NULL; *m = given->m; r = 1; } LeaveCriticalSection(&lock); return r; }
static void bfree(i32 pipe) { (void)pipe; EnterCriticalSection(&lock); if (given) { free(given); given = NULL; } LeaveCriticalSection(&lock); }
static int take(u64 call, void *out, int size, int id, u8 *failed) {
  int r = 0;
  EnterCriticalSection(&lock);
  for (Node **p = &results; *p; p = &(*p)->next) if ((*p)->call == call) {
    Node *n = *p;
    if (id && n->m.id != id) break;
    memset(out, 0, size); memcpy(out, n->data, size < n->m.size ? size : n->m.size);
    if (failed) *failed = (u8)n->failed;
    *p = n->next; free(n); r = 1; break;
  }
  LeaveCriticalSection(&lock);
  return r;
}
static int bresult(i32 pipe, u64 call, void *out, int size, int id, u8 *failed) { (void)pipe; return take(call, out, size, id, failed); }
static int one(void) { return 1; }
static int nothing(void) { return 0; }

/* ------------------------------------------------------------ the interfaces */

static void *face(const char *version);

static i32 THIS client_one(void *t) { (void)t; return 1; }
static i32 THIS client_pipe(void *t, i32 p) { (void)t; (void)p; return 1; }
static void *THIS client_face(void *t, i32 user, i32 pipe, const char *v) { (void)t; (void)user; (void)pipe; return face(v); }
static void *THIS client_face2(void *t, i32 pipe, const char *v) { (void)t; (void)pipe; return face(v); }

static i32 THIS yes0(void *t) { (void)t; return 1; }
static void *THIS user_id(void *t, u64 *out) { (void)t; *out = me; return out; }
static i32 THIS user_auth(void *t, const void *ticket, i32 n, u64 id) { (void)t; (void)ticket; (void)n; (void)id; return 1; } /* not a valid ticket */
static i32 THIS user_licence(void *t, u64 id, u32 a) { (void)t; (void)id; (void)a; return 2; } /* nobody asked Steam, so nobody knows */
static const char *THIS text_lang(void *t) { (void)t; return lang; }
static const char *THIS text_land(void *t) { (void)t; return "US"; }
static const char *THIS text_name(void *t) { (void)t; return player; }
static const char *THIS text_friend(void *t, u64 id) { (void)t; return id == me ? player : "[unknown]"; }
static u32 THIS utils_app(void *t) { (void)t; return app; }
static u32 THIS utils_time(void *t) { (void)t; return (u32)time(NULL); }
static i32 THIS utils_power(void *t) { (void)t; return 255; }
static i32 THIS utils_done(void *t, u64 call, u8 *failed) { int r = 0; (void)t; EnterCriticalSection(&lock); for (Node *n = results; n; n = n->next) if (n->call == call) { r = 1; if (failed) *failed = (u8)n->failed; } LeaveCriticalSection(&lock); return r; }
static i32 THIS utils_result(void *t, u64 call, void *out, i32 size, i32 id, u8 *failed) { (void)t; return take(call, out, size, id, failed); }
static i32 THIS utils_why(void *t, u64 call) { (void)t; (void)call; return -1; }

#define LOCK EnterCriticalSection(&lock)
#define UNLOCK LeaveCriticalSection(&lock)
static i32 THIS st_request(void *t) { (void)t; LOCK; post_stats(); UNLOCK; return 1; }
static i32 THIS st_get_i(void *t, const char *n, i32 *v) { (void)t; if (!n || !v) return 0; LOCK; Stat *s = stat(n, 0); *v = !s ? 0 : s->real ? (i32)s->v.f : s->v.i; UNLOCK; return 1; }
static i32 THIS st_get_f(void *t, const char *n, float *v) { (void)t; if (!n || !v) return 0; LOCK; Stat *s = stat(n, 0); *v = !s ? 0 : s->real ? s->v.f : (float)s->v.i; UNLOCK; return 1; }
static i32 THIS st_set_i(void *t, const char *n, i32 v) { (void)t; if (!n) return 0; LOCK; Stat *s = stat(n, 1); if (s) { s->real = 0; s->v.i = v; } UNLOCK; return s != NULL; }
static i32 THIS st_set_f(void *t, const char *n, float v) { (void)t; if (!n) return 0; LOCK; Stat *s = stat(n, 1); if (s) { s->real = 1; s->v.f = v; } UNLOCK; return s != NULL; }
static i32 THIS st_avg(void *t, const char *n, float c, double secs) { (void)t; if (!n) return 0; LOCK; Stat *s = stat(n, 1); if (s) { s->real = 1; s->sum += c; s->secs += secs; s->v.f = s->secs > 0 ? (float)(s->sum / s->secs) : 0; } UNLOCK; return s != NULL; }
static i32 THIS st_when(void *t, const char *n, u8 *on, u32 *at) { (void)t; if (!n) return 0; LOCK; Medal *m = medal(n, 0); if (on) *on = m && m->on; if (at) *at = m && m->on ? m->at : 0; UNLOCK; return 1; }
static i32 THIS st_got(void *t, const char *n, u8 *on) { return st_when(t, n, on, NULL); }
static i32 THIS st_on(void *t, const char *n) {
  (void)t; if (!n) return 0;
  LOCK; Medal *m = medal(n, 1);
  if (m && !m->on) { m->on = 1; m->fresh = 1; m->at = (u32)time(NULL); keep_medals(); }
  UNLOCK; return m != NULL;
}
static i32 THIS st_off(void *t, const char *n) { (void)t; if (!n) return 0; LOCK; Medal *m = medal(n, 0); if (m && m->on) { m->on = m->fresh = 0; m->at = 0; keep_medals(); } UNLOCK; return m != NULL; }
typedef struct { u64 game; u8 group; char name[128]; u32 now, most; } Stored;
static void post_stored(const char *name, u32 now, u32 most) { Stored s; memset(&s, 0, sizeof s); s.game = game_id(); strncpy(s.name, name, 127); s.now = now; s.most = most; post(1103, &s, sizeof s); }
static i32 THIS st_store(void *t) {
  struct { u64 game; u32 result; } s = { game_id(), 1 };
  (void)t; LOCK;
  keep_stats(); post(1102, &s, sizeof s);
  for (int i = 0; i < nMedals; i++) if (medals[i].fresh) { medals[i].fresh = 0; post_stored(medals[i].name, 0, 0); }
  UNLOCK; return 1;
}
static i32 THIS st_progress(void *t, const char *n, u32 now, u32 most) {
  (void)t; if (!n || !most || now >= most) return 0;
  LOCK; FILE *f = open_in(L"progress.txt", L"ab"); if (f) { fprintf(f, "%s\t%u\t%u\n", n, now, most); fclose(f); } post_stored(n, now, most); UNLOCK;
  return 1;
}
static u32 THIS st_count(void *t) { (void)t; return (u32)nMedals; }
static const char *THIS st_name(void *t, u32 i) { (void)t; return i < (u32)nMedals ? medals[i].name : ""; }
static const char *THIS st_attr(void *t, const char *n, const char *k) {
  const char *r = ""; (void)t; if (!n || !k) return r;
  LOCK; Medal *m = medal(n, 0);
  if (m) r = !strcmp(k, "name") ? (m->title && *m->title ? m->title : m->name) : !strcmp(k, "desc") ? (m->about ? m->about : "") : !strcmp(k, "hidden") ? (m->hidden ? "1" : "0") : "";
  UNLOCK; return r;
}
static u64 THIS st_user(void *t, u64 id) { u8 d[24] = { 0 }; u64 g = game_id(), r; u32 ok = id == me ? 1 : 2; (void)t; memcpy(d, &g, 8); memcpy(d + 8, &ok, 4); memcpy(d + 12, &id, 8); LOCK; r = answer(1101, d, 24); UNLOCK; return r; }
static i32 THIS st_uget_i(void *t, u64 id, const char *n, i32 *v) { return id == me && st_get_i(t, n, v); }
static i32 THIS st_uget_f(void *t, u64 id, const char *n, float *v) { return id == me && st_get_f(t, n, v); }
static i32 THIS st_ugot(void *t, u64 id, const char *n, u8 *on) { return id == me && st_when(t, n, on, NULL); }
static i32 THIS st_uwhen(void *t, u64 id, const char *n, u8 *on, u32 *at) { return id == me && st_when(t, n, on, at); }
static i32 THIS st_reset(void *t, u8 all) { (void)t; LOCK; free(stats); stats = NULL; nStats = 0; keep_stats(); if (all) { for (int i = 0; i < nMedals; i++) medals[i].on = medals[i].fresh = 0; keep_medals(); } UNLOCK; return 1; }
/* The oldest versions name the game in every call. */
static i32 THIS st1_request(void *t, u64 g) { (void)g; return st_request(t); }
static i32 THIS st1_store(void *t, u64 g) { (void)g; return st_store(t); }
static i32 THIS st1_get_i(void *t, u64 g, const char *n, i32 *v) { (void)g; return st_get_i(t, n, v); }
static i32 THIS st1_get_f(void *t, u64 g, const char *n, float *v) { (void)g; return st_get_f(t, n, v); }
static i32 THIS st1_set_i(void *t, u64 g, const char *n, i32 v) { (void)g; return st_set_i(t, n, v); }
static i32 THIS st1_set_f(void *t, u64 g, const char *n, float v) { (void)g; return st_set_f(t, n, v); }
static i32 THIS st1_got(void *t, u64 g, const char *n, u8 *on) { (void)g; return st_when(t, n, on, NULL); }
static i32 THIS st1_on(void *t, u64 g, const char *n) { (void)g; return st_on(t, n); }
static i32 THIS st1_off(void *t, u64 g, const char *n) { (void)g; return st_off(t, n); }

/* ------------------------------------------------------------ small files that a game would keep in Steam's cloud */

/* "Is there a cloud?" gets a no, and most games then use their own folder as they did before. Whoever writes all the same finds it again. */
static int where(const char *n, wchar_t *out) {
  wchar_t w[400]; int i;
  if (!n || !*n || strstr(n, "..") || strchr(n, ':') || !MultiByteToWideChar(CP_UTF8, 0, n, -1, w, 400)) return 0;
  for (i = 0; w[i]; i++) { if (w[i] == '/') w[i] = '\\'; if (w[i] < 32 || wcschr(L"*?\"<>|", w[i])) w[i] = '_'; }
  for (i = 0; w[i] == '\\'; i++);
  _snwprintf(out, 1099, L"%ls\\remote\\%ls", dir, w + i); out[1099] = 0;
  return w[i] != 0;
}
static void folders(wchar_t *p) { for (wchar_t *c = p + wcslen(dir) + 1; (c = wcschr(c, '\\')); c++) { *c = 0; CreateDirectoryW(p, NULL); *c = '\\'; } }
static i32 size_of(const char *n, u64 *at) { wchar_t p[1100]; WIN32_FILE_ATTRIBUTE_DATA a; if (!where(n, p) || !GetFileAttributesExW(p, GetFileExInfoStandard, &a) || (a.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY)) return -1; if (at) *at = ((((u64)a.ftLastWriteTime.dwHighDateTime << 32) | a.ftLastWriteTime.dwLowDateTime) - 116444736000000000ull) / 10000000; return (i32)a.nFileSizeLow; }
static i32 write_all(const char *n, const void *d, i32 size) { wchar_t p[1100], q[1110]; FILE *f; if (size < 0 || !where(n, p)) return 0; folders(p); _snwprintf(q, 1109, L"%ls.new", p); if (!(f = _wfopen(q, L"wb"))) return 0; int ok = !size || fwrite(d, 1, size, f) == (size_t)size; ok = !fclose(f) && ok; return ok && MoveFileExW(q, p, MOVEFILE_REPLACE_EXISTING); }
static i32 read_some(const char *n, void *d, u32 from, i32 size) { wchar_t p[1100]; FILE *f; if (size < 0 || !where(n, p) || !(f = _wfopen(p, L"rb"))) return 0; fseek(f, from, SEEK_SET); i32 r = (i32)fread(d, 1, size, f); fclose(f); return r; }
static i32 THIS rs_write(void *t, const char *n, const void *d, i32 size) { (void)t; return write_all(n, d, size); }
static i32 THIS rs_read(void *t, const char *n, void *d, i32 size) { (void)t; return read_some(n, d, 0, size); }
static i32 THIS rs_exists(void *t, const char *n) { (void)t; return size_of(n, NULL) >= 0; }
static i32 THIS rs_size(void *t, const char *n) { i32 s = size_of(n, NULL); (void)t; return s < 0 ? 0 : s; }
static u64 THIS rs_time(void *t, const char *n) { u64 at = 0; (void)t; size_of(n, &at); return at; }
static i32 THIS rs_delete(void *t, const char *n) { wchar_t p[1100]; (void)t; return where(n, p) && DeleteFileW(p); }
static char (*names)[260]; static int nNames;
static void walk(const wchar_t *rel) {
  wchar_t p[1100]; WIN32_FIND_DATAW d; HANDLE h;
  _snwprintf(p, 1099, L"%ls\\remote\\%ls*", dir, rel); p[1099] = 0;
  if ((h = FindFirstFileW(p, &d)) == INVALID_HANDLE_VALUE) return;
  do {
    wchar_t q[600]; if (d.cFileName[0] == '.') continue;
    _snwprintf(q, 599, L"%ls%ls", rel, d.cFileName); q[599] = 0;
    if (d.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY) { wcsncat(q, L"\\", 598 - wcslen(q)); walk(q); }
    else if (nNames < 2000) { void *m = realloc(names, (nNames + 1) * sizeof *names); if (!m) break; names = m; if (WideCharToMultiByte(CP_UTF8, 0, q, -1, names[nNames], 260, NULL, NULL)) { for (char *c = names[nNames]; *c; c++) if (*c == '\\') *c = '/'; nNames++; } }
  } while (FindNextFileW(h, &d));
  FindClose(h);
}
static i32 THIS rs_count(void *t) { (void)t; LOCK; nNames = 0; walk(L""); UNLOCK; return nNames; }
static const char *THIS rs_name(void *t, i32 i, i32 *size) { (void)t; if (i < 0 || i >= nNames) { if (size) *size = 0; return ""; } if (size) *size = size_of(names[i], NULL); return names[i]; }
static i32 THIS rs_quota(void *t, u64 *all, u64 *left) { (void)t; if (all) *all = 1ull << 30; if (left) *left = 1ull << 30; return 1; }
static i32 THIS rs_quota_old(void *t, i32 *all, i32 *left) { (void)t; if (all) *all = 1 << 30; if (left) *left = 1 << 30; return 1; }
static u64 THIS rs_write_later(void *t, const char *n, const void *d, u32 size) { u32 ok = write_all(n, d, (i32)size) ? 1 : 2; u64 r; (void)t; LOCK; r = answer(1331, &ok, 4); UNLOCK; return r; }
static struct { u64 call; char name[260]; u32 from; } reads[32]; static int nReads;
static u64 THIS rs_read_later(void *t, const char *n, u32 from, u32 size) {
  struct { u64 call; u32 result, from, read; } d = { 0, 1, from, 0 }; i32 all = size_of(n, NULL); u64 r; (void)t;
  if (all < 0 || strlen(n) > 259 || from > (u32)all) return 0;
  d.read = size < (u32)all - from ? size : (u32)all - from; d.call = calls + 1;
  LOCK; r = answer(1332, &d, sizeof d); int k = nReads++ % 32; reads[k].call = r; strcpy(reads[k].name, n); reads[k].from = from; UNLOCK;
  return r;
}
static i32 THIS rs_read_done(void *t, u64 call, void *out, u32 size) { (void)t; for (int k = 0; k < 32; k++) if (call && reads[k].call == call) { reads[k].call = 0; return read_some(reads[k].name, out, reads[k].from, (i32)size) == (i32)size; } return 0; }
static struct { u64 id; char name[260]; u8 *d; i32 n; } streams[16]; static u64 nStreams;
static u64 THIS rs_open(void *t, const char *n) { (void)t; if (!n || strlen(n) > 259) return ~0ull; for (int k = 0; k < 16; k++) if (!streams[k].id) { streams[k].id = ++nStreams; strcpy(streams[k].name, n); streams[k].d = NULL; streams[k].n = 0; return streams[k].id; } return ~0ull; }
static int stream(u64 h) { for (int k = 0; k < 16; k++) if (h && streams[k].id == h) return k; return -1; }
static i32 THIS rs_chunk(void *t, u64 h, const void *d, i32 size) { int k = stream(h); (void)t; if (k < 0 || size < 0) return 0; u8 *p = realloc(streams[k].d, streams[k].n + size + 1); if (!p) return 0; memcpy(p + streams[k].n, d, size); streams[k].d = p; streams[k].n += size; return 1; }
static i32 THIS rs_close(void *t, u64 h) { int k = stream(h); (void)t; if (k < 0) return 0; i32 r = write_all(streams[k].name, streams[k].d, streams[k].n); free(streams[k].d); streams[k].id = 0; return r; }
static i32 THIS rs_cancel(void *t, u64 h) { int k = stream(h); (void)t; if (k < 0) return 0; free(streams[k].d); streams[k].id = 0; return 1; }

/* ------------------------------------------------------------ everything else: a function that does nothing, with the right shape */

#ifdef _WIN64
static u64 none0(void) { return 0; }
static const char *none_s(void) { return ""; }
static double none_f(void) { return 0; }
static void *none_i(void *t, u64 *out) { (void)t; *out = 0; return out; }
#define ZERO(n) static void *none_r##n(void *t, void *out) { (void)t; memset(out, 0, n); return out; }
ZERO(2) ZERO(13) ZERO(20) ZERO(40)
static void *none(char kind, int size, int bytes) { (void)bytes; return kind == 's' ? (void *)none_s : kind == 'f' ? (void *)none_f : kind == 'i' ? (void *)none_i : kind == 'r' ? (size == 2 ? (void *)none_r2 : size == 13 ? (void *)none_r13 : size == 20 ? (void *)none_r20 : (void *)none_r40) : (void *)none0; }
#else
/* Here the function itself takes its parameters off the stack, so there is one for every length. */
static const char empty[1] = "";
static void zero(void *p, int n) { memset(p, 0, n); }
#define N(B) \
  __attribute__((naked)) static void none0_##B(void) { __asm__("xorl %eax,%eax\n xorl %edx,%edx\n ret $" #B); } \
  __attribute__((naked)) static void none_s_##B(void) { __asm__("movl %0,%%eax\n ret $" #B :: "i"(empty)); } \
  __attribute__((naked)) static void none_f_##B(void) { __asm__("fldz\n ret $" #B); } \
  __attribute__((naked)) static void none_i_##B(void) { __asm__("movl 4(%esp),%eax\n movl $0,(%eax)\n movl $0,4(%eax)\n ret $" #B); } \
  __attribute__((naked)) static void none_r2_##B(void) { __asm__("movl 4(%esp),%eax\n movw $0,(%eax)\n ret $" #B); } \
  __attribute__((naked)) static void none_r_##B(void) { __asm__("pushl $13\n pushl 8(%%esp)\n calll *%0\n addl $8,%%esp\n movl 4(%%esp),%%eax\n ret $" #B :: "m"(zero13)); } \
  __attribute__((naked)) static void none_r20_##B(void) { __asm__("pushl $20\n pushl 8(%%esp)\n calll *%0\n addl $8,%%esp\n movl 4(%%esp),%%eax\n ret $" #B :: "m"(zero13)); } \
  __attribute__((naked)) static void none_r40_##B(void) { __asm__("pushl $40\n pushl 8(%%esp)\n calll *%0\n addl $8,%%esp\n movl 4(%%esp),%%eax\n ret $" #B :: "m"(zero13)); }
static void (*zero13)(void *, int) = zero;
N(0) N(4) N(8) N(12) N(16) N(20) N(24) N(28) N(32) N(36) N(40) N(44) N(48)
#define ROW(P) { P##_0, P##_4, P##_8, P##_12, P##_16, P##_20, P##_24, P##_28, P##_32, P##_36, P##_40, P##_44, P##_48 }
static void (*const shapes[8][13])(void) = { ROW(none0), ROW(none_s), ROW(none_f), ROW(none_i), ROW(none_r2), ROW(none_r), ROW(none_r20), ROW(none_r40) };
static void *none(char kind, int size, int bytes) { int k = kind == 's' ? 1 : kind == 'f' ? 2 : kind == 'i' ? 3 : kind == 'r' ? (size == 2 ? 4 : size == 13 ? 5 : size == 20 ? 6 : 7) : 0; return (void *)shapes[k][bytes / 4 > 12 ? 12 : bytes / 4]; }
#endif

#include "interfaces.h"

typedef struct { void **vtable; int which; } Object;
static Object *objects[sizeof faces / sizeof *faces];

/* "STEAMUSERSTATS_INTERFACE_VERSION012" and "SteamUserStats012" are the same thing. */
static void plain(const char *v, char *out) {
  int n = 0; char low[96]; int i;
  for (i = 0; v[i] && i < 95; i++) low[i] = v[i] >= 'A' && v[i] <= 'Z' ? v[i] + 32 : v[i];
  low[i] = 0;
  char *c = strstr(low, "_interface_v");
  if (c) { char *d = c + 12; if (!strncmp(d, "ersion", 6)) d += 6; memmove(c, d, strlen(d) + 1); }
  for (i = 0; low[i]; i++) if (low[i] != '_') out[n++] = low[i];
  out[n] = 0;
}
static void *face(const char *version) {
  char v[96]; int best = -1, i; size_t head;
  if (!version) return NULL;
  plain(version, v);
  for (head = strlen(v); head && v[head - 1] >= '0' && v[head - 1] <= '9'; head--);
  for (i = 0; i < (int)(sizeof faces / sizeof *faces); i++) {
    if (!strcmp(faces[i].name, v)) { best = i; break; }
    /* A newer version than any known one: Valve usually adds at the end. */
    if (!strncmp(faces[i].name, v, head) && faces[i].name[head] >= '0' && faces[i].name[head] <= '9' && (best < 0 || strcmp(faces[i].name, faces[best].name) > 0)) best = i;
  }
  if (best < 0) return NULL;
  EnterCriticalSection(&lock);
  if (!objects[best]) {
    const Face *f = faces + best; int more = 60; /* for what a newer version added */
    Object *o = calloc(1, sizeof *o); void **t = calloc(f->n + more, sizeof *t);
    if (o && t) {
      for (i = 0; i < f->n; i++) { const Fn *m = functions + f->at + i; t[i] = m->own ? own[m->own] : none(m->kind, m->size, m->bytes); }
      for (; i < f->n + more; i++) t[i] = none('0', 0, 0);
      o->vtable = t; o->which = best; objects[best] = o;
      /* From version 13 on, a game doesn't ask any more: Steam has everything ready at the start. */
      if (!strncmp(f->name, "steamuserstats", 14) && atoi(f->name + 14) >= 13) post_stats();
    }
  }
  LeaveCriticalSection(&lock);
  return objects[best];
}

/* ------------------------------------------------------------ what this file is asked for by name */

static void *create(const char *v, int *code) { void *p = face(v); if (code) *code = p ? 0 : 1; return p; }
static int is_known(const char *v) { return face(v) != NULL; }

#define NAMES(X) X(CreateInterface, create) X(Steam_BGetCallback, bget) X(Steam_FreeLastCallback, bfree) X(Steam_GetAPICallResult, bresult) X(Steam_CreateSteamPipe, one) X(Steam_BReleaseSteamPipe, one) \
  X(Steam_ConnectToGlobalUser, one) X(Steam_CreateGlobalUser, nothing) X(Steam_CreateLocalUser, nothing) X(Steam_ReleaseUser, nothing) X(Steam_BConnected, one) X(Steam_BLoggedOn, one) X(Steam_LogOn, nothing) X(Steam_LogOff, nothing) \
  X(Steam_IsKnownInterface, is_known) X(Steam_NotifyMissingInterface, nothing) X(Steam_ReleaseThreadLocalMemory, nothing) X(Steam_SetLocalIPBinding, nothing) X(Steam_InitiateGameConnection, nothing) X(Steam_TerminateGameConnection, nothing) \
  X(Steam_BGetTEncryptedAppTicket, nothing) X(Steam_GetGSHandle, nothing) X(Steam_GSBLoggedOn, nothing) X(Steam_GSBSecure, nothing) X(Steam_GSGetSteam2GetEncryptionKeyToSendToNewClient, nothing) X(Steam_GSGetSteamID, nothing) X(Steam_GSLogOff, nothing) X(Steam_GSLogOn, nothing) \
  X(Steam_GSRemoveUserConnect, nothing) X(Steam_GSSendSteam2UserConnect, nothing) X(Steam_GSSendSteam3UserConnect, nothing) X(Steam_GSSendUserDisconnect, nothing) X(Steam_GSSendUserStatusResponse, nothing) X(Steam_GSSetServerType, nothing) X(Steam_GSSetSpawnCount, nothing) \
  X(Steam_GSUpdateStatus, nothing) X(Steam_GSUserHasLicenseForApp, nothing) X(Steam_GSGetSteamGameConnectToken, nothing) X(Breakpad_SteamMiniDumpInit, nothing) X(Breakpad_SteamSetAppID, nothing) X(Breakpad_SteamSetSteamID, nothing) X(Breakpad_SteamSendMiniDump, nothing) \
  X(Breakpad_SteamWriteMiniDumpSetComment, nothing) X(Breakpad_SteamWriteMiniDumpUsingExceptionInfoWithBuildId, nothing)
#define VAR(N, F) void *go_##N = (void *)F;
NAMES(VAR)
int ready;
void wake(void);
/* Loading another library has to wait until Windows is done with this one, so it happens at the first call. */
#ifdef _WIN64
#define JUMP(N, F) __attribute__((naked)) EXPORT void N(void) { __asm__("cmpl $0,ready(%rip)\n jne 1f\n push %rcx\n push %rdx\n push %r8\n push %r9\n subq $40,%rsp\n call wake\n addq $40,%rsp\n pop %r9\n pop %r8\n pop %rdx\n pop %rcx\n 1: jmp *go_" #N "(%rip)"); }
#else
#define JUMP(N, F) __attribute__((naked)) EXPORT void N(void) { __asm__("cmpl $0,_ready\n jne 1f\n call _wake\n 1: jmp *_go_" #N); }
#endif
NAMES(JUMP)

/* Another program that happened to start now: it gets the real client. */
static HINSTANCE this_file;
static void pass_on(void) {
  wchar_t p[700]; DWORD n = sizeof p; HMODULE real;
  if (RegGetValueW(HKEY_CURRENT_USER, L"Software\\Reborn Game Launcher\\Steam", L"Client" ARCH, RRF_RT_REG_SZ, NULL, p, &n) || !(real = LoadLibraryExW(p, NULL, LOAD_WITH_ALTERED_SEARCH_PATH)) || real == this_file) real = NULL;
#define REAL(N, F) { void *q = real ? (void *)GetProcAddress(real, #N) : NULL; go_##N = q ? q : (void *)nothing; }
  NAMES(REAL)
}
void wake(void) { EnterCriticalSection(&lock); if (!ready) { pass_on(); ready = 1; } LeaveCriticalSection(&lock); }
static void env_text(const wchar_t *name, char *out, int n) { wchar_t w[400]; if (GetEnvironmentVariableW(name, w, 400)) WideCharToMultiByte(CP_UTF8, 0, w, -1, out, n, NULL, NULL); }

BOOL WINAPI DllMain(HINSTANCE self, DWORD why, LPVOID reserved) {
  (void)reserved;
  if (why != DLL_PROCESS_ATTACH) return TRUE;
  DisableThreadLibraryCalls(self); this_file = self;
  InitializeCriticalSection(&lock);
  DWORD n = GetEnvironmentVariableW(L"RGL_STEAM", dir, 700);
  if (!n || n >= 700) return TRUE; /* passed on at the first call */
  ready = 1;
  char t[32] = "";
  env_text(L"RGL_STEAM_APP", t, 32); app = strtoul(t, NULL, 10);
  strcpy(player, "Player"); env_text(L"RGL_PLAYER", player, 128); env_text(L"RGL_LANGUAGE", lang, 32);
  load();
  FILE *f = open_in(L"here.txt", L"wb"); /* the launcher can put the registry back now */
  if (f) { fprintf(f, "%lu\n", GetCurrentProcessId()); fclose(f); }
  return TRUE;
}
