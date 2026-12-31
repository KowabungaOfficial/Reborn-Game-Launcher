import { app, dialog } from 'electron'

// The same program starts the launcher, finishes an update of it, and shows achievements and itself over games on Wayland.
const job = process.argv.find((a) => a.startsWith('--finish-update='))?.slice('--finish-update='.length)
if (job) (require('./finish') as typeof import('./finish')).finish(job).catch((e) => { dialog.showErrorBox('Reborn Game Launcher could not finish the update', String(e?.message ?? e)); app.exit(1) })
else if (process.argv.includes('--show-cards')) (require('./cards') as typeof import('./cards')).serveCards().catch(() => app.exit(1))
else if (process.argv.includes('--show-over')) (require('./over') as typeof import('./over')).serveOver().catch(() => app.exit(1))
else require('./index')
