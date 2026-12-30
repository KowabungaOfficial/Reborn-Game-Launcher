import { app, dialog } from 'electron'

// The same program starts the launcher, and finishes an update of it.
const job = process.argv.find((a) => a.startsWith('--finish-update='))?.slice('--finish-update='.length)
if (job) (require('./finish') as typeof import('./finish')).finish(job).catch((e) => { dialog.showErrorBox('Reborn Game Launcher could not finish the update', String(e?.message ?? e)); app.exit(1) })
else require('./index')
