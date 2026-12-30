import fs from 'node:fs'
import { parentPort, workerData } from 'node:worker_threads'
import { makeHasher, type Extra } from './hash'

/** Reading games can take a while, so it happens beside the launcher. */
const ready = makeHasher(fs.readFileSync(workerData.wasm))
parentPort!.on('message', async (m: { id: number; console: number; file: string; extra?: Extra }) => {
  const hash = await ready.then((h) => h(m.console, m.file, m.extra), () => null)
  parentPort!.postMessage({ id: m.id, hash })
})
