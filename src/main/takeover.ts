import { app, dialog } from 'electron'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { isPortable, pcName, portableDirs, settleIn } from './portable'

/**
 * Before it was called Reborn Game Launcher, this launcher was called Savepoint. Whoever used it then keeps everything:
 * the folder with the settings, library, saves and sign-ins gets the new name. This has to happen before Chromium opens it.
 */
export const OLD_NAME = 'Savepoint'

/** Moves `old` to `now` and corrects the paths written down inside. Says whether it did. Throws when a file is in use. */
export function takeOver(old: string, now: string): boolean {
  if (fs.existsSync(path.join(now, 'settings.json')) || !fs.existsSync(path.join(old, 'settings.json'))) return false
  fs.rmSync(now, { recursive: true, force: true }) // no settings in it: only what a first start leaves behind
  fs.renameSync(old, now)
  const inside = (s: string) => JSON.stringify(s).slice(1, -1)
  for (const n of fs.readdirSync(now)) {
    // The two big lists come from the internet and hold no paths of this PC.
    if (!n.endsWith('.json') || /^(save-locations|cloud-list)/.test(n)) continue
    const f = path.join(now, n), text = fs.readFileSync(f, 'utf8')
    const next = [[old, now], [old.replace(/\\/g, '/'), now.replace(/\\/g, '/')]].reduce((t, [a, b]) => t.split(inside(a!)).join(inside(b!)), text)
    if (next !== text) fs.writeFileSync(f, next)
  }
  return true
}

export interface Place {
  /** Settings, library and saves. */
  dataDir: string
  /** Sign-ins and sync state, which only hold for this PC. The same folder, except in the portable version. */
  pcDir: string
  portable: boolean
  /** This start took over from Savepoint. */
  tookOver: boolean
}

/** Decides where everything is kept. Chromium's own files go there too, so this comes before anything else. */
export function prepareData(): Place {
  const appDir = path.dirname(process.execPath)
  if (!process.env.RGL_DATA && app.isPackaged && isPortable(appDir)) {
    try {
      const dirs = portableDirs(appDir, pcName(os.hostname(), os.userInfo().username, process.platform))
      app.setPath('userData', dirs.pcDir)
      settleIn(dirs.dataDir, dirs.pcDir, appDir, process.platform === 'win32')
      return { ...dirs, portable: true, tookOver: false }
    } catch (e: any) {
      dialog.showErrorBox('Reborn Game Launcher can’t write to its folder', `The portable version keeps everything in its own folder, but it may not write to:\n${appDir}\n\nMove it to a folder of your own, such as one on your desktop or on a USB stick, and start it there.\n\n${e?.code ?? e}`)
      process.exit(1)
    }
  }
  const tookOver = installedData(), dataDir = app.getPath('userData')
  return { dataDir, pcDir: dataDir, portable: false, tookOver }
}

/** Returns true when this start took over from Savepoint. */
function installedData(): boolean {
  if (process.env.RGL_DATA) { app.setPath('userData', process.env.RGL_DATA); return false }
  const now = app.getPath('userData'), old = path.join(path.dirname(now), OLD_NAME)
  try { return takeOver(old, now) } catch {
    // Savepoint still runs or a file is held open: use its folder as it is, and move it at another start.
    if (!fs.existsSync(path.join(now, 'settings.json')) && fs.existsSync(path.join(old, 'settings.json'))) app.setPath('userData', old)
    return false
  }
}
