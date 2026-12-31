/*
 * Windows: batteries that Windows itself doesn't tell, or only roughly. See read.h.
 *   rgl-batteries near             AirPods and Beats around the PC, from what they announce. The launcher picks its own.
 *   rgl-batteries fast <address>   earbuds and headphones with Google's Fast Pair
 *   rgl-batteries pads             controllers of the Xbox family, which XInput only calls "low" or "full"
 * It ends when its input is closed, so it never stays behind without the launcher.
 */
#define COBJMACROS
#define WIN32_LEAN_AND_MEAN
#include <winsock2.h>
#include <ws2bth.h>
#include <windows.h>
#include <inspectable.h>
#include <roapi.h>
#include <winstring.h>
#include "read.h"

/* The few parts of Windows' own interfaces that are needed, in their order. IUnknown has 3 functions, IInspectable 6. */
#define FN(o, i, ...) ((HRESULT(STDMETHODCALLTYPE *)(void *, ##__VA_ARGS__))(*(void ***)(o))[i])
#define DROP(o) do { if (o) { IUnknown_Release((IUnknown *)(o)); (o) = NULL; } } while (0)
static const GUID WATCHER = { 0xa6ac336f, 0xf3d3, 0x4297, { 0x8d, 0x6c, 0xc8, 0x1e, 0xa6, 0x62, 0x3f, 0x40 } };
static const GUID HANDLER = { 0x90eb4eca, 0xd465, 0x5ea0, { 0xa6, 0x1c, 0x03, 0x3c, 0x8c, 0x5e, 0xce, 0xf2 } };
static const GUID ARGS = { 0x27987ddf, 0xe596, 0x41be, { 0x8d, 0x43, 0x9e, 0x67, 0x31, 0xd4, 0xa9, 0x13 } };
static const GUID BYTES = { 0x905a0fef, 0xbc53, 0x11df, { 0x8c, 0x49, 0x00, 0x1e, 0x4f, 0xc6, 0x86, 0xda } };
static const GUID AGILE = { 0x94ea2b94, 0xe9cc, 0x49e0, { 0xc0, 0xff, 0xee, 0x64, 0xca, 0x8f, 0x5b, 0x90 } };
static const GUID UNKNOWN = { 0, 0, 0, { 0xc0, 0, 0, 0, 0, 0, 0, 0x46 } };
static const GUID PADS = { 0xeb8d0792, 0xe95a, 0x4b19, { 0xaf, 0xc7, 0x0a, 0x59, 0xf8, 0xbf, 0x75, 0x9e } };
static const GUID PAD2 = { 0x43c0c035, 0xbb73, 0x4756, { 0xa7, 0x87, 0x3e, 0xd6, 0xbe, 0xa6, 0x17, 0xbd } };
static const GUID POWER = { 0xdcecc681, 0x3963, 0x4da6, { 0x95, 0x5d, 0x55, 0x3f, 0x3b, 0x6f, 0x61, 0x61 } };

/* Waits until the launcher closes the input. */
static void until_closed(void) { char c[64]; DWORD n; HANDLE in = GetStdHandle(STD_INPUT_HANDLE); while (ReadFile(in, c, sizeof c, &n, NULL) && n) {} }
static DWORD WINAPI leave(void *x) { (void)x; until_closed(); ExitProcess(0); }

static CRITICAL_SECTION one;
static HRESULT STDMETHODCALLTYPE ask(void *me, REFIID id, void **out) {
  if (IsEqualGUID(id, &HANDLER) || IsEqualGUID(id, &UNKNOWN) || IsEqualGUID(id, &AGILE)) { *out = me; return S_OK; }
  *out = NULL; return E_NOINTERFACE;
}
static ULONG STDMETHODCALLTYPE keep(void *me) { (void)me; return 1; } /* there is one, for as long as the program runs */
/** Somebody near said something. */
static HRESULT STDMETHODCALLTYPE heard(void *me, void *watcher, IUnknown *raw) {
  void *a = NULL, *ad = NULL, *list = NULL; INT16 rssi = 0; UINT32 count = 0;
  (void)me; (void)watcher;
  if (!raw || FAILED(IUnknown_QueryInterface(raw, &ARGS, &a))) return S_OK;
  FN(a, 6, INT16 *)(a, &rssi);
  FN(a, 10, void **)(a, &ad);
  if (ad) FN(ad, 11, void **)(ad, &list);          /* ManufacturerData */
  if (list) FN(list, 7, UINT32 *)(list, &count);   /* Size */
  for (UINT32 i = 0; i < count && i < 8; i++) {
    void *m = NULL, *data = NULL, *access = NULL; UINT16 company = 0; UINT32 n = 0; BYTE *p = NULL; struct cells b; int model;
    if (FAILED(FN(list, 6, UINT32, void **)(list, i, &m)) || !m) continue; /* GetAt */
    FN(m, 6, UINT16 *)(m, &company);
    if (company == 0x004C && SUCCEEDED(FN(m, 8, void **)(m, &data)) && data) {
      FN(data, 7, UINT32 *)(data, &n);             /* Length */
      if (SUCCEEDED(IUnknown_QueryInterface((IUnknown *)data, &BYTES, &access)) && SUCCEEDED(FN(access, 3, BYTE **)(access, &p)) && p && (model = near_by(p, n, &b))) {
        EnterCriticalSection(&one); say("near", model, rssi, &b); LeaveCriticalSection(&one);
      }
    }
    DROP(access); DROP(data); DROP(m);
  }
  DROP(list); DROP(ad); DROP(a);
  return S_OK;
}

static int listen_near(void) {
  static void *table[] = { ask, keep, keep, heard }, *me = table;
  static const WCHAR NAME[] = L"Windows.Devices.Bluetooth.Advertisement.BluetoothLEAdvertisementWatcher";
  HSTRING name = NULL; IInspectable *o = NULL; void *w = NULL; INT64 token = 0; int status = 0;
  InitializeCriticalSection(&one);
  WindowsCreateString(NAME, sizeof NAME / 2 - 1, &name);
  if (FAILED(RoActivateInstance(name, &o)) || FAILED(IInspectable_QueryInterface(o, &WATCHER, &w))) return 4;
  /* Only listening, as Windows does all the time. Asking back would cost the earbuds' battery. */
  FN(w, 12, int)(w, 0);
  if (FAILED(FN(w, 19, void *, INT64 *)(w, &me, &token)) || FAILED(FN(w, 17)(w))) return 3;
  CreateThread(NULL, 0, leave, NULL, 0, NULL);
  for (;;) { Sleep(5000); if (FAILED(FN(w, 10, int *)(w, &status)) || status > 1) return 3; } /* Bluetooth was turned off */
}

static int reference(void *report, int at) {
  void *r = NULL; INT32 v = -1;
  if (SUCCEEDED(FN(report, at, void **)(report, &r)) && r) { FN(r, 6, INT32 *)(r, &v); DROP(r); }
  return v;
}
static int pads(void) {
  static const WCHAR NAME[] = L"Windows.Gaming.Input.RawGameController";
  HSTRING name = NULL; void *all = NULL, *list = NULL; UINT32 count = 0; int first = 1;
  WindowsCreateString(NAME, sizeof NAME / 2 - 1, &name);
  if (FAILED(RoGetActivationFactory(name, &PADS, &all))) return 4;
  /* Windows needs a moment to find them. */
  for (int i = 0; i < 25; i++) {
    DROP(list);
    if (SUCCEEDED(FN(all, 10, void **)(all, &list)) && list && SUCCEEDED(FN(list, 7, UINT32 *)(list, &count)) && count && i > 5) break;
    Sleep(100);
  }
  printf("{\"how\":\"pads\",\"list\":[");
  for (UINT32 i = 0; i < count; i++) {
    void *p = NULL, *second = NULL, *power = NULL, *report = NULL; UINT16 vendor = 0, product = 0; HSTRING h = NULL; char text[256] = ""; int state = 0;
    if (FAILED(FN(list, 6, UINT32, void **)(list, i, &p)) || !p) continue;
    FN(p, 9, UINT16 *)(p, &product); FN(p, 10, UINT16 *)(p, &vendor);
    if (SUCCEEDED(IUnknown_QueryInterface((IUnknown *)p, &PAD2, &second)) && SUCCEEDED(FN(second, 8, HSTRING *)(second, &h)) && h) {
      WideCharToMultiByte(CP_UTF8, 0, WindowsGetStringRawBuffer(h, NULL), -1, text, sizeof text, NULL, NULL); WindowsDeleteString(h);
      for (char *c = text; *c; c++) if (*c == '"' || *c == '\\' || (unsigned char)*c < 32) *c = ' ';
    }
    if (SUCCEEDED(IUnknown_QueryInterface((IUnknown *)p, &POWER, &power)) && SUCCEEDED(FN(power, 6, void **)(power, &report)) && report) {
      int full = reference(report, 8), left = reference(report, 9);
      FN(report, 10, int *)(report, &state);
      if (full > 0 && left >= 0 && state) { printf("%s{\"name\":\"%s\",\"vendor\":%u,\"product\":%u,\"percent\":%d,\"charging\":%s}", first ? "" : ",", text, vendor, product, left >= full ? 100 : (int)((INT64)left * 100 / full), state == 3 ? "true" : "false"); first = 0; }
    }
    DROP(report); DROP(power); DROP(second); DROP(p);
  }
  puts("]}"); fflush(stdout);
  return 0;
}

static int fast_pair(const char *who) {
  static const GUID SERVICE = { 0xdf21fe2c, 0x2515, 0x4fdb, { 0x88, 0x86, 0xf1, 0x2c, 0x4d, 0x67, 0x92, 0x7c } };
  WSADATA w; SOCKADDR_BTH to; unsigned a[6]; BTH_ADDR at = 0; uint8_t d[2048]; size_t have = 0; int k, got; struct cells b = NOTHING;
  if (sscanf(who, "%2x:%2x:%2x:%2x:%2x:%2x", a, a + 1, a + 2, a + 3, a + 4, a + 5) != 6 || WSAStartup(0x202, &w)) return 2;
  for (int i = 0; i < 6; i++) at = at << 8 | a[i];
  SOCKET s = socket(AF_BTH, SOCK_STREAM, BTHPROTO_RFCOMM);
  memset(&to, 0, sizeof to); to.addressFamily = AF_BTH; to.btAddr = at; to.serviceClassId = SERVICE;
  CreateThread(NULL, 0, leave, NULL, 0, NULL);
  if (s == INVALID_SOCKET || connect(s, (SOCKADDR *)&to, sizeof to)) return WSAGetLastError() == WSASERVICE_NOT_FOUND || WSAGetLastError() == WSAEADDRNOTAVAIL ? 4 : 3;
  while ((k = recv(s, (char *)d + have, (int)(sizeof d - have), 0)) > 0) {
    size_t used = fast(d, have += (size_t)k, &b, (got = 0, &got));
    memmove(d, d + used, have -= used);
    if (have == sizeof d) have = 0;
    if (got) say("fast", 0, 0, &b);
  }
  return 0;
}

int main(int n, char **v) {
  if (n == 4 && !strcmp(v[1], "decode")) return decode(v[2], v[3]);
  if (n == 3 && !strcmp(v[1], "fast")) return fast_pair(v[2]);
  if (n != 2 || FAILED(RoInitialize(RO_INIT_MULTITHREADED))) return 2;
  return !strcmp(v[1], "near") ? listen_near() : !strcmp(v[1], "pads") ? pads() : 2;
}
