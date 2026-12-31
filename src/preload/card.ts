import { contextBridge, ipcRenderer } from 'electron'

/** The pop-up tells where its card is, whether the pointer is on it, and that it was clicked. */
export interface CardBridge { spot(r: { x: number; y: number; width: number; height: number }): void; over(on: boolean): void; click(): void }
contextBridge.exposeInMainWorld('card', { spot: (r) => ipcRenderer.send('card', 'spot', r), over: (on) => ipcRenderer.send('card', 'over', on), click: () => ipcRenderer.send('card', 'click') } satisfies CardBridge)
