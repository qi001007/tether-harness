// Windows PowerShell may exit successfully without running its script when
// detached. Keep it attached to this short-lived, hidden Node process instead.
const { spawn } = require('node:child_process')
const { createInterface } = require('node:readline')
const path = require('node:path')

const [dataDir, ownerPid] = process.argv.slice(2)
const app = path.resolve(__dirname, '..', '..', 'Tether.exe')
const powershell = path.join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
const worker = spawn(powershell, [
  '-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
  '-File', path.join(__dirname, 'migrate-standalone-node.ps1'), '-Action', 'Switch',
  '-AppExe', app, '-AppDataDir', dataDir, '-OwnerActivityVerified', '-WaitForAppExit', ownerPid, '-LaunchFromHelper'
], { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] })

let ready = false
createInterface({ input: worker.stdout }).on('line', line => {
  if (line === 'TETHER_MIGRATION_READY' && !ready) {
    ready = true
    process.stdout.write(line + '\n')
  } else if (line === 'TETHER_MIGRATION_REOPEN' && ready) {
    // The replacement APP must survive this helper's Windows job.
    const replacement = spawn(app, [], {
      cwd: path.dirname(app), detached: true, windowsHide: true, stdio: 'ignore'
    })
    replacement.unref()
  }
})
worker.once('close', code => { process.exitCode = ready && code === 0 ? 0 : 1 })
