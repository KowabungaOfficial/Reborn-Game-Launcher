# layout.txt -> interfaces.h: which function of steam.c stands where, and the shape of all others.
import re, os
here = os.path.dirname(os.path.abspath(__file__))
OWN = {  # "interface name/overload": the function in steam.c, and the bytes of its parameters on 32 bit
  'steamclient CreateSteamPipe': ('client_one', 0), 'steamclient BReleaseSteamPipe': ('client_pipe', 4), 'steamclient ConnectToGlobalUser': ('client_pipe', 4), 'steamclient BShutdownIfAllPipesClosed': ('client_one', 0), 'steamclient BConnected': None,
  'steamuser GetHSteamUser': ('yes0', 0), 'steamuser BLoggedOn': ('yes0', 0), 'steamuser BConnected': ('yes0', 0), 'steamuser GetSteamID': ('user_id', 4), 'steamuser BeginAuthSession': ('user_auth', 16), 'steamuser UserHasLicenseForApp': ('user_licence', 12),
  'steamgameserver BeginAuthSession': ('user_auth', 16), 'steamgameserver UserHasLicenseForApp': ('user_licence', 12),
  'steamapps GetCurrentGameLanguage': ('text_lang', 0), 'steamapps GetAvailableGameLanguages': ('text_lang', 0),
  'steamutils GetConnectedUniverse': ('yes0', 0), 'steamutils GetServerRealTime': ('utils_time', 0), 'steamutils GetIPCountry': ('text_land', 0), 'steamutils GetCurrentBatteryPower': ('utils_power', 0), 'steamutils GetAppID': ('utils_app', 0), 'steamutils GetSteamUILanguage': ('text_lang', 0),
  'steamutils IsAPICallCompleted': ('utils_done', 12), 'steamutils GetAPICallResult': ('utils_result', 24), 'steamutils GetAPICallFailureReason': ('utils_why', 8),
  'steamfriends GetPersonaName': ('text_name', 0), 'steamfriends GetPersonaState': ('yes0', 0), 'steamfriends GetFriendPersonaName': ('text_friend', 8),
  'steamremotestorage FileWrite': ('rs_write', 12), 'steamremotestorage FileRead': ('rs_read', 12), 'steamremotestorage FileExists': ('rs_exists', 4), 'steamremotestorage FilePersisted': ('rs_exists', 4), 'steamremotestorage FileForget': ('rs_exists', 4), 'steamremotestorage FileDelete': ('rs_delete', 4),
  'steamremotestorage GetFileSize': ('rs_size', 4), 'steamremotestorage GetFileTimestamp': ('rs_time', 4), 'steamremotestorage GetFileCount': ('rs_count', 0), 'steamremotestorage GetFileNameAndSize': ('rs_name', 8),
  'steamremotestorage FileWriteAsync': ('rs_write_later', 12), 'steamremotestorage FileReadAsync': ('rs_read_later', 12), 'steamremotestorage FileReadAsyncComplete': ('rs_read_done', 16),
  'steamremotestorage FileWriteStreamOpen': ('rs_open', 4), 'steamremotestorage FileWriteStreamWriteChunk': ('rs_chunk', 16), 'steamremotestorage FileWriteStreamClose': ('rs_close', 8), 'steamremotestorage FileWriteStreamCancel': ('rs_cancel', 8),
}
STATS = {'RequestCurrentStats': ('request', 0), 'GetStat/int': ('get_i', 8), 'GetStat/float': ('get_f', 8), 'SetStat/int': ('set_i', 8), 'SetStat/float': ('set_f', 8), 'GetAchievement': ('got', 8), 'SetAchievement': ('on', 4), 'ClearAchievement': ('off', 4), 'StoreStats': ('store', 0),
  'UpdateAvgRateStat': ('avg', 16), 'GetAchievementAndUnlockTime': ('when', 12), 'GetAchievementDisplayAttribute': ('attr', 8), 'IndicateAchievementProgress': ('progress', 12), 'GetNumAchievements': ('count', 0), 'GetAchievementName': ('name', 4), 'RequestUserStats': ('user', 8),
  'GetUserStat/int': ('uget_i', 16), 'GetUserStat/float': ('uget_f', 16), 'GetUserAchievement': ('ugot', 16), 'GetUserAchievementAndUnlockTime': ('uwhen', 20), 'ResetAllStats': ('reset', 4)}
used, odd = [''], []
def parts(f):
  if ':' in f: n, k, b = f.split(':'); return [(n, k, int(b))]
  c, f = f.split('*') if '*' in f else (1, f)
  m = re.fullmatch(r'(r\d+)\.(\d+)|([0-9a-z])(\d+)', f)
  return [('', m[1] or m[3], int(m[2] or m[4]) * 4)] * int(c)
def number(name): 
  if name not in used: used.append(name)
  return used.index(name)
rows, faces = [], []
for line in open(os.path.join(here, 'layout.txt')):
  if line.startswith('#') or not line.strip(): continue
  key, *fns = line.split()
  family, start = re.sub(r'\d+$', '', key), len(rows)
  for name, kind, size in (y for f in fns for y in parts(f)):
    own = 0
    if family == 'steamclient' and re.match(r'(DEPRECATED_)?GetISteam', name): own = number({12: 'client_face', 8: 'client_face2'}[size]) if size in (8, 12) else 0
    elif family == 'steamuserstats' and name in STATS:
      n, want = STATS[name]
      if size == want: own = number('st_' + n)
      elif size == want + 8 and n in ('request', 'store', 'get_i', 'get_f', 'set_i', 'set_f', 'got', 'on', 'off'): own = number('st1_' + n)
      else: odd.append((key, name, size))
    elif family == 'steamremotestorage' and name == 'GetQuota': own = number('rs_quota_old' if int(key[-3:]) < 14 else 'rs_quota')
    elif OWN.get(family + ' ' + name):
      n, want = OWN[family + ' ' + name]
      if size == want: own = number(n)
      else: odd.append((key, name, size))
    rows.append(f"{{'{kind[0]}',{int(kind[1:] or 0) if kind[0] == 'r' else 0},{size},{own}}}")
  faces.append(f'{{"{key}",{start},{len(rows) - start}}}')
print(len(faces), 'interfaces,', len(rows), 'functions; another shape than expected, so left alone:', odd)
with open(os.path.join(here, 'interfaces.h'), 'w') as o:
  o.write('/* Made by make.py from layout.txt. */\ntypedef struct { char kind; u8 size, bytes, own; } Fn;\ntypedef struct { const char *name; unsigned short at, n; } Face;\n')
  o.write('static void *const own[] = { ' + ', '.join('(void *)' + (u or '0') for u in used) + ' };\n')
  for name, all_, t in (('functions', rows, 'Fn'), ('faces', faces, 'Face')):
    o.write(f'static const {t} {name}[] = {{\n')
    for i in range(0, len(all_), 12): o.write(','.join(all_[i:i + 12]) + ',\n')
    o.write('};\n')
