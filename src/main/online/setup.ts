import { randomBytes } from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import type { Env } from '../env'
import { isFile, readJson, writeAtomic } from '../fsx'
import type { SetupStep } from './types'

const q = (s: string) => `'${s.replace(/'/g, "''")}'`

/** The lines that run every step and write down which of them ended. */
export function setupScript(steps: { exe: string; args: string[]; key: string }[], out: string): string {
  return ['$ErrorActionPreference = "Continue"', ...steps.map((s) => {
    const msi = /\.msi$/i.test(s.exe), exe = msi ? 'msiexec.exe' : s.exe, args = msi ? ['/i', s.exe, ...(s.args.length ? s.args : ['/quiet', '/norestart'])] : s.args
    // Start-Process joins the arguments itself and doesn't quote them. NSIS wants its folder without quotes, and MSI only around the value.
    const line = args.map((a) => (/^(\/D|_\?)=/.test(a) ? a : /^[A-Z]+=.*\s/.test(a) ? `${a.slice(0, a.indexOf('=') + 1)}"${a.slice(a.indexOf('=') + 1)}"` : /\s/.test(a) && !a.startsWith('"') ? `"${a}"` : a)).join(' ')
    return `try { $p = Start-Process -FilePath ${q(exe)} ${/[\\/]/.test(s.exe) ? `-WorkingDirectory ${q(path.win32.dirname(s.exe))} ` : '-WindowStyle Hidden '}${line ? `-ArgumentList ${q(line)} ` : ''}-Wait -PassThru; if (@(0,1638,1641,3010) -contains $p.ExitCode) { Add-Content -LiteralPath ${q(out)} -Value ${q(s.key)} } } catch { }`
  })].join('\r\n')
}

/** Runs a script with administrator rights. Windows asks the person once. */
export async function elevated(text: string, dir: string, env: Env) {
  const script = path.join(dir, `setup-${randomBytes(6).toString('hex')}.ps1`)
  await writeAtomic(script, `\uFEFF${text}`)
  await env.powershell(`Start-Process powershell.exe -Verb RunAs -WindowStyle Hidden -Wait -ArgumentList '-NoProfile -ExecutionPolicy Bypass -File "${script.replace(/'/g, "''")}"'`, 45 * 60_000).catch(() => {})
  await fs.rm(script, { force: true }).catch(() => {})
}

/** What was set up for a folder has to be done again when a game comes back into it. */
export async function forgetSetup(dir: string, file: string) {
  const done = await readJson<string[]>(file)
  if (done?.some((k) => k.includes(dir))) await writeAtomic(file, JSON.stringify(done.filter((k) => !k.includes(dir))))
}

/** Takes a game's entries out of Windows' list of programs, after its folder is gone. */
export async function forgetInWindows(dir: string, keys: string[], home: string, env: Env) {
  const at = dir.replace(/[\\/]+$/, '')
  const found = `$at = ${q(at)}; $all = @(foreach ($r in 'HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall','HKLM:\\SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall') { Get-ChildItem $r -ErrorAction SilentlyContinue | Where-Object { ([string]$_.GetValue('InstallLocation')).Replace('/', '\\').TrimEnd('\\') -eq $at } | ForEach-Object { $_.PSPath } }); $all += @(${keys.length ? `@(${keys.map(q).join(',')})` : '@()'} | Where-Object { Test-Path -LiteralPath $_ } | ForEach-Object { (Get-Item -LiteralPath $_).PSPath })`
  if (!(await env.powershell(`${found}; if ($all) { 'yes' }`).catch(() => '')).includes('yes')) return
  await elevated(`$ErrorActionPreference = 'Continue'\r\n${found}\r\n$all | Select-Object -Unique | ForEach-Object { Remove-Item -LiteralPath $_ -Recurse -Force }`, home, env)
}

/**
 * Windows only: runtimes that came with a game, installed with one single question from Windows for all of them.
 * What is on this PC already isn't installed again. Returns what the person should know, if anything.
 */
export async function setUpOnce(steps: SetupStep[], file: string, env: Env): Promise<string | undefined> {
  const done = new Set((await readJson<string[]>(file)) ?? []), todo: { name: string; exe: string; args: string[]; key: string }[] = []
  for (const s of steps) {
    const windows = s.exe === 'reg.exe'
    if (!windows && !(await isFile(s.exe))) continue
    // GOG's own helper writes something else for every game, and so do EA's. The runtimes are the same for all.
    const key = `${path.basename(s.exe).toLowerCase()}/${windows ? 0 : (await fs.stat(s.exe)).size}/${/scriptinterpreter/i.test(s.exe) || s.own ? [s.own, ...s.args].filter(Boolean).join(' ') : ''}`
    if (!done.has(key) && !todo.some((t) => t.key === key)) todo.push({ ...s, key })
  }
  if (!todo.length) return undefined
  const out = `${file}.log`
  await fs.rm(out, { force: true })
  await elevated(setupScript(todo, out), path.dirname(file), env)
  const ok = new Set(((await fs.readFile(out, 'utf8').catch(() => '')) || '').replace(/\uFEFF/g, '').split(/\r?\n/).filter(Boolean))
  await fs.rm(out, { force: true }).catch(() => {})
  await writeAtomic(file, JSON.stringify([...done, ...ok]))
  const left = todo.filter((t) => !ok.has(t.key))
  return left.length ? `${left.map((t) => t.name).join(', ')} ${left.length === 1 ? 'wasn’t' : 'weren’t'} installed. If the game doesn’t start, choose “Check the files” on its page.` : undefined
}
