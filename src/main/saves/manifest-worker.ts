import { parentPort, workerData } from 'node:worker_threads'
import fs from 'node:fs'
import { buildIndex } from './manifest-index'

const { input, output } = workerData as { input: string; output: string }
const text = fs.readFileSync(input, 'utf8')
const index = buildIndex(text)
fs.writeFileSync(output + '.tmp', JSON.stringify(index))
fs.renameSync(output + '.tmp', output)
parentPort!.postMessage({ games: index.games.length })
