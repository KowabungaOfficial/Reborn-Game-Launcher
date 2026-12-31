/* rgl-galaxy.exe: stands where GOG Galaxy's own service would be.
 *
 * GOG's library in a game first asks Windows to start a service called GalaxyCommunication, and only then looks for Galaxy on its
 * line. This one starts, waits and does nothing else; the launcher itself answers on the line (src/main/medals/galaxy.ts).
 *
 *   rgl-galaxy.exe install   puts it in place, unless Galaxy's own is there
 *   rgl-galaxy.exe remove    takes it away again
 *
 * In a Wine prefix everybody may do that. On Windows it takes an administrator once, so there the program goes to a folder that only
 * administrators can change, and runs with the few rights of a local service. */
#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <sddl.h>
#include <wchar.h>

#define NAME L"GalaxyCommunication"
static SERVICE_STATUS_HANDLE handle; static HANDLE over;
static void say(DWORD state) { SERVICE_STATUS s = { SERVICE_WIN32_OWN_PROCESS, state, state == SERVICE_RUNNING ? SERVICE_ACCEPT_STOP | SERVICE_ACCEPT_SHUTDOWN : 0, 0, 0, 0, 0 }; SetServiceStatus(handle, &s); }
static DWORD WINAPI hear(DWORD what, DWORD type, void *data, void *mine) { (void)type; (void)data; (void)mine; if (what == SERVICE_CONTROL_STOP || what == SERVICE_CONTROL_SHUTDOWN) SetEvent(over); return NO_ERROR; }
static void WINAPI serve(DWORD n, wchar_t **a) {
  (void)n; (void)a;
  if (!(handle = RegisterServiceCtrlHandlerExW(NAME, hear, NULL))) return;
  over = CreateEventW(NULL, TRUE, FALSE, NULL);
  say(SERVICE_RUNNING);
  /* A game only needs it for a moment. It is started again for the next one. */
  WaitForSingleObject(over, 10 * 60 * 1000);
  say(SERVICE_STOPPED);
}

static BOOL wine(void) { return GetProcAddress(GetModuleHandleW(L"ntdll.dll"), "wine_get_version") != NULL; }
static void folder(wchar_t *to) { DWORD n = GetEnvironmentVariableW(L"ProgramW6432", to, 300); if (!n || n > 299) GetEnvironmentVariableW(L"ProgramFiles", to, 300); wcscat(to, L"\\Reborn Game Launcher Service"); }

static int install(void) {
  wchar_t me[700], dir[400], to[800], quoted[810]; SC_HANDLE m, s; int code = 1;
  GetModuleFileNameW(NULL, me, 700); folder(dir);
  if (!(m = OpenSCManagerW(NULL, NULL, SC_MANAGER_CONNECT | SC_MANAGER_CREATE_SERVICE))) return 5;
  if ((s = OpenServiceW(m, NAME, SERVICE_QUERY_CONFIG))) {
    /* Galaxy's own stays. Ours is brought up to date. */
    BYTE b[8192]; DWORD n; BOOL ours = QueryServiceConfigW(s, (QUERY_SERVICE_CONFIGW *)b, sizeof b, &n) && wcsstr(((QUERY_SERVICE_CONFIGW *)b)->lpBinaryPathName, L"rgl-galaxy.exe");
    CloseServiceHandle(s); CloseServiceHandle(m);
    if (ours) { _snwprintf(to, 799, L"%ls\\rgl-galaxy.exe", dir); to[799] = 0; CopyFileW(me, to, FALSE); }
    return 0;
  }
  CreateDirectoryW(dir, NULL);
  /* Some games look here first. Outside of Wine nothing pretends that Galaxy is installed. */
  if (wine()) RegSetKeyValueW(HKEY_LOCAL_MACHINE, L"SOFTWARE\\GOG.com\\GalaxyClient\\paths", L"client", REG_SZ, L"C:\\Program Files\\GOG Galaxy", 27 * sizeof(wchar_t));
  _snwprintf(to, 799, L"%ls\\rgl-galaxy.exe", dir); to[799] = 0;
  if (CopyFileW(me, to, FALSE)) {
    _snwprintf(quoted, 809, L"\"%ls\"", to); quoted[809] = 0;
    if ((s = CreateServiceW(m, NAME, L"GOG achievements for Reborn Game Launcher", SERVICE_ALL_ACCESS, SERVICE_WIN32_OWN_PROCESS, SERVICE_DEMAND_START, SERVICE_ERROR_IGNORE, quoted, NULL, NULL, NULL, wine() ? NULL : L"NT AUTHORITY\\LocalService", NULL))) {
      /* Games run without special rights, and have to be able to start it. */
      PSECURITY_DESCRIPTOR d;
      if (ConvertStringSecurityDescriptorToSecurityDescriptorW(L"D:(A;;CCLCSWRPWPDTLOCRRC;;;SY)(A;;CCDCLCSWRPWPDTLOCRSDRCWDWO;;;BA)(A;;CCLCSWRPLOCRRC;;;IU)", SDDL_REVISION_1, &d, NULL)) { SetServiceObjectSecurity(s, DACL_SECURITY_INFORMATION, d); LocalFree(d); }
      SERVICE_DESCRIPTIONW text = { L"Lets GOG games tell Reborn Game Launcher about achievements while GOG Galaxy isn't there. It does nothing by itself." };
      ChangeServiceConfig2W(s, SERVICE_CONFIG_DESCRIPTION, &text);
      CloseServiceHandle(s); code = 0;
    } else code = 6;
  }
  CloseServiceHandle(m);
  return code;
}
static int remove_it(void) {
  wchar_t dir[400], to[800]; SC_HANDLE m = OpenSCManagerW(NULL, NULL, SC_MANAGER_CONNECT), s; SERVICE_STATUS st; BYTE b[8192]; DWORD n;
  if (!m) return 5;
  if ((s = OpenServiceW(m, NAME, SERVICE_QUERY_CONFIG | SERVICE_STOP | DELETE))) {
    if (QueryServiceConfigW(s, (QUERY_SERVICE_CONFIGW *)b, sizeof b, &n) && wcsstr(((QUERY_SERVICE_CONFIGW *)b)->lpBinaryPathName, L"rgl-galaxy.exe")) { ControlService(s, SERVICE_CONTROL_STOP, &st); DeleteService(s); Sleep(500); }
    CloseServiceHandle(s);
  }
  CloseServiceHandle(m);
  folder(dir); _snwprintf(to, 799, L"%ls\\rgl-galaxy.exe", dir); to[799] = 0;
  DeleteFileW(to); RemoveDirectoryW(dir);
  return 0;
}

int WINAPI wWinMain(HINSTANCE self, HINSTANCE before, PWSTR line, int show) {
  SERVICE_TABLE_ENTRYW table[] = { { (wchar_t *)NAME, serve }, { NULL, NULL } };
  (void)self; (void)before; (void)show;
  if (!wcsncmp(line, L"install", 7)) return install();
  if (!wcsncmp(line, L"remove", 6)) return remove_it();
  return StartServiceCtrlDispatcherW(table) ? 0 : 1;
}
