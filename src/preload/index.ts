import { contextBridge, ipcRenderer } from 'electron'
import type { Api } from '../shared/types'
import { METHODS } from '../shared/methods'

const on = (channel: string) => (cb: (x: any) => void) => {
  const h = (_: unknown, x: any) => cb(x)
  ipcRenderer.on(channel, h)
  return () => { ipcRenderer.removeListener(channel, h) }
}

const api: Record<string, unknown> = { onState: on('state'), onToast: on('toast'), onAsk: on('ask'), onFront: on('front'), onChat: on('chat'), onPad: on('pad'), onPadRaw: on('pad-raw') }
for (const m of METHODS) {
  api[m] = async (...args: unknown[]) => {
    const r = await ipcRenderer.invoke(`api:${m}`, ...args)
    if (r && r.error !== undefined) throw new Error(r.error) // plain message, without Electron's prefix
    return r?.value
  }
}
contextBridge.exposeInMainWorld('api', api as unknown as Api)
