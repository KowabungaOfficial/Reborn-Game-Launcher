/* rgl-start.exe <program> [parameters...]
 *
 * For games in Proton: writes down where the client is, in the game's own prefix, and starts the game. Proton writes its own
 * client there at every start, so this has to come after it. RGL_STEAM_FILES: the folder of the two libraries.
 * RGL_STEAM_APP: the game's number at Steam. Proton puts another one into the usual variables.
 * RGL_GALAXY: puts that program's service into the prefix first, for games that ask GOG Galaxy.
 * On Windows the launcher does the same by itself. */
#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <wchar.h>

static void set(HKEY k, const wchar_t *name, const wchar_t *dir, const wchar_t *file) { wchar_t p[900]; _snwprintf(p, 899, L"%ls\\%ls", dir, file); p[899] = 0; RegSetValueExW(k, name, 0, REG_SZ, (const BYTE *)p, (DWORD)(wcslen(p) + 1) * sizeof *p); }

int WINAPI wWinMain(HINSTANCE self, HINSTANCE before, PWSTR line, int show) {
  wchar_t files[700]; HKEY k; DWORD n = GetEnvironmentVariableW(L"RGL_STEAM_FILES", files, 700), code = 1, me = GetCurrentProcessId();
  STARTUPINFOW s = { .cb = sizeof s }; PROCESS_INFORMATION p;
  (void)self; (void)before; (void)show;
  if (n && n < 700 && !RegCreateKeyExW(HKEY_CURRENT_USER, L"Software\\Valve\\Steam\\ActiveProcess", 0, NULL, 0, KEY_SET_VALUE, NULL, &k, NULL)) {
    set(k, L"SteamClientDll", files, L"rgl-steam.dll"); set(k, L"SteamClientDll64", files, L"rgl-steam64.dll");
    RegSetValueExW(k, L"pid", 0, REG_DWORD, (const BYTE *)&me, sizeof me);
    RegCloseKey(k);
  }
  n = GetEnvironmentVariableW(L"RGL_STEAM_APP", files, 700);
  if (n && n < 700) { SetEnvironmentVariableW(L"SteamAppId", files); SetEnvironmentVariableW(L"SteamGameId", files); }
  n = GetEnvironmentVariableW(L"RGL_GALAXY", files, 690);
  if (n && n < 690) {
    wchar_t c[720]; STARTUPINFOW q = { .cb = sizeof q };
    _snwprintf(c, 719, L"\"%ls\" install", files); c[719] = 0;
    if (CreateProcessW(NULL, c, NULL, NULL, FALSE, 0, NULL, NULL, &q, &p)) { WaitForSingleObject(p.hProcess, 15000); CloseHandle(p.hThread); CloseHandle(p.hProcess); }
  }
  while (*line == ' ') line++;
  s.dwFlags = STARTF_USESHOWWINDOW | STARTF_USESTDHANDLES; s.wShowWindow = SW_SHOWNORMAL;
  s.hStdInput = GetStdHandle(STD_INPUT_HANDLE); s.hStdOutput = GetStdHandle(STD_OUTPUT_HANDLE); s.hStdError = GetStdHandle(STD_ERROR_HANDLE);
  if (!*line || !CreateProcessW(NULL, line, NULL, NULL, TRUE, 0, NULL, NULL, &s, &p)) return 9;
  CloseHandle(p.hThread);
  WaitForSingleObject(p.hProcess, INFINITE);
  GetExitCodeProcess(p.hProcess, &code);
  CloseHandle(p.hProcess);
  return (int)code;
}
