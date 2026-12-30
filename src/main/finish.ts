import { palette, USUAL } from '../shared/colors'
import { app, BrowserWindow, Menu } from 'electron'
import { spawn } from 'node:child_process'
import path from 'node:path'
import { cleanEnv } from './env'
import { raw, swapIn, waitForExit, waitForFile, workDir, type Job } from './swap'

/** The last step of an update on Windows, done by the new version: it takes the old one's place, then opens. */
export async function finish(jobFile: string) {
  const job: Job = JSON.parse(await raw.readFile(jobFile, 'utf8'))
  const work = workDir(job.dir)
  app.setPath('userData', path.join(work, 'profile')) // the launcher's own data belongs to the launcher
  app.setAppUserModelId('io.github.kowabungaofficial.RebornGameLauncher')
  await app.whenReady()
  Menu.setApplicationMenu(null)
  const look = job.dark ? 'dark' : 'light', color = palette(look, job.colors?.[look])?.['--bg'] ?? USUAL[look].back
  const win = new BrowserWindow({
    width: 1240, height: 800, ...job.bounds, show: false, backgroundColor: color, title: 'Reborn Game Launcher', icon: path.join(__dirname, '..', 'renderer', 'icon.png'),
    titleBarStyle: 'hidden', closable: false, minimizable: false, maximizable: false, resizable: false, webPreferences: { contextIsolation: true, sandbox: true },
  })
  app.on('window-all-closed', () => {})
  await win.loadFile(path.join(__dirname, '..', 'renderer', 'finish.html'), { query: { from: job.from, to: job.to, theme: look, colors: JSON.stringify(job.colors ?? {}) } })
  win.show()
  await raw.writeFile(path.join(work, 'ready'), '')

  // The old version may still be finishing an upload.
  await waitForExit(job.pid, 180_000)
  let args = [`--updated-from=${job.from}`]
  try { await swapIn(job.dir) } catch { args = ['--update-failed'] }
  spawn(path.join(job.dir, job.exe), [...args, ...job.flags], { cwd: job.dir, detached: true, stdio: 'ignore', env: cleanEnv() }).unref()
  await waitForFile(path.join(work, 'started'), 40_000)
  app.exit(0)
}
