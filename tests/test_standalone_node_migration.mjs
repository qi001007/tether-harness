import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

test('Windows migration keeps its hidden PowerShell worker alive after the APP exits', {
  skip: process.platform !== 'win32', timeout: 20000
}, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tether-handoff-'))
  const helper = path.join(dir, 'standalone-node-helper.cjs')
  const marker = path.join(dir, 'ready')
  try {
    fs.copyFileSync(new URL('../desktop/standalone-node-helper.cjs', import.meta.url), helper)
    fs.writeFileSync(path.join(dir, 'migrate-standalone-node.ps1'), `
param($Action,$AppExe,$AppDataDir,[switch]$OwnerActivityVerified,[int]$WaitForAppExit,[switch]$LaunchFromHelper)
if ($Action -ne 'Switch' -or !$OwnerActivityVerified -or !$LaunchFromHelper) { exit 1 }
$parent = Get-Process -Id $WaitForAppExit -ErrorAction Stop
[Console]::Out.WriteLine('TETHER_MIGRATION_READY')
[Console]::Out.Flush()
if ($parent.WaitForExit(8000)) { [IO.File]::WriteAllText((Join-Path $AppDataDir 'ready'), 'ok') }
`)
    execFileSync(process.execPath, ['-e', `
      const child = require('node:child_process').spawn(process.execPath,
        [process.argv[1], process.argv[2], String(process.pid)],
        { windowsHide: true, detached: true, stdio: ['ignore', 'pipe', 'ignore'] })
      child.stdout.on('data', data => {
        if (data.toString().trim() === 'TETHER_MIGRATION_READY') process.exit(0)
      })
      child.once('exit', () => process.exit(1))
    `, helper, dir], { windowsHide: true, timeout: 10000 })
    for (let i = 0; i < 80 && !fs.existsSync(marker); i++) await new Promise(resolve => setTimeout(resolve, 50))
    assert.equal(fs.readFileSync(marker, 'utf8'), 'ok')
  } finally {
    for (const name of ['ready', 'migrate-standalone-node.ps1', 'standalone-node-helper.cjs']) {
      if (fs.existsSync(path.join(dir, name))) fs.unlinkSync(path.join(dir, name))
    }
    fs.rmdirSync(dir)
  }
})

test('Windows migration stops only planned processes and reopens the APP after task failures', {
  skip: process.platform !== 'win32'
}, () => {
  const script = String.raw`
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$syntax = [System.Management.Automation.Language.Parser]::ParseFile($env:TETHER_MIGRATION_TEST_SCRIPT, [ref]$null, [ref]$null)
$definitions = $syntax.FindAll({
    param($node) $node -is [System.Management.Automation.Language.FunctionDefinitionAst]
}, $false)
foreach ($definition in $definitions) { . ([ScriptBlock]::Create($definition.Extent.Text)) }

function Expect($Actual,$Expected) {
    if ($Actual -cne $Expected) { throw "Expected '$Expected', got '$Actual'" }
}

$utf8 = [Text.UTF8Encoding]::new($false)
$target = Join-Path $env:TEMP ("tether-journal-" + [guid]::NewGuid() + ".json")
try {
    Write-Json $target @{phase='switching'}
    Write-Json $target @{phase='rolled_back'}
    Expect (Read-Json $target).phase 'rolled_back'
} finally { [IO.File]::Delete($target) }
$legacy = @{nodeMode='external';device='fixture'}
$previous = @{phase='switching';device='fixture';port=42;database='store';workspace='ws';tasks=@(@{name='node';path='\';enabled=$true})}
$active = @{managed=@{consolePort=42;database='store';workspace='ws'};tasks=@(@{name='node';path='\';enabled=$true})}
Expect (Restored-ExternalNode $previous $legacy $active) $true
$active.tasks[0].enabled = $false
Expect (Restored-ExternalNode $previous $legacy $active) $false
$active.tasks[0].enabled = $true
$active.managed.database = 'another'
Expect (Restored-ExternalNode $previous $legacy $active) $false
$script:calls = @()
$script:portOwner = $null
function User-Processes($Filter) {
    if ($Filter -notmatch '^ProcessId=(\d+)$') { throw 'Broad process search' }
    $processes[[int]$Matches[1]]
}
function Stop-Process($Id,[switch]$Force,$ErrorAction) { $script:calls += "stop:$Id" }
function Get-NetTCPConnection($LocalPort,$State,$ErrorAction) {
    if ($script:portOwner) { [pscustomobject]@{OwningProcess=$script:portOwner} }
}

$launcher = [pscustomobject]@{ProcessId=100; CreationDate=1; ExecutablePath='D:\Node\.venv\Scripts\python.exe'; CommandLine='fixture launcher'}
$node = [pscustomobject]@{ProcessId=101; CreationDate=2; ExecutablePath='C:\Python313\python.exe'; CommandLine='fixture tether.node.agent'}
$unrelated = [pscustomobject]@{ProcessId=102; CreationDate=3; ExecutablePath=$node.ExecutablePath; CommandLine='unrelated script'}
$processes = @{100=$launcher; 101=$node; 102=$unrelated}
$plan = [pscustomobject]@{launcherProcess=$launcher; process=$node; managed=@{consolePort=18894}}
Stop-LegacyNode $plan
Expect ($script:calls -join ',') 'stop:100,stop:101'

$script:calls = @()
$script:portOwner = 102
try { Stop-LegacyNode $plan; throw 'Accepted an unrelated listener' }
catch { Expect $_.Exception.Message 'TETHER_MIGRATION_OLD_CONSOLE_STILL_BOUND' }
Expect ($script:calls -join ',') 'stop:100,stop:101'

$processes[101] = [pscustomobject]@{ProcessId=101; CreationDate=4; ExecutablePath=$node.ExecutablePath; CommandLine=$node.CommandLine}
$script:calls = @()
try { Stop-PlannedProcess $node; throw 'Stopped a reused PID' }
catch { Expect $_.Exception.Message 'TETHER_MIGRATION_LEGACY_PROCESS_CHANGED' }
Expect $script:calls.Count 0

$ownerSid = 'S-1-fixture'
$script:restoreDenied = $false
$script:enabled = @{}
function Get-ScheduledTask($TaskName,$TaskPath) {
    [pscustomobject]@{Principal=@{UserId='S-1-fixture'}; Settings=@{Enabled=$script:enabled[$TaskName]}}
}
function Disable-ScheduledTask($TaskName,$TaskPath) {
    $script:calls += "disable:$TaskName"
    if ($TaskName -eq 'watchdog') { throw 'permission denied' }
    $script:enabled[$TaskName] = $false
}
function Enable-ScheduledTask($TaskName,$TaskPath) {
    $script:calls += "enable:$TaskName"
    if ($script:restoreDenied) { throw 'permission denied' }
    $script:enabled[$TaskName] = $true
}
function Write-Json($File,$State) { $script:calls += "journal:$($State.phase)" }
function Start-App($Path) { $script:calls += "reopen:$Path" }
foreach ($restoreDenied in @($false,$true)) {
    $script:restoreDenied = $restoreDenied
    $script:calls = @()
    $script:enabled = @{node=$true; watchdog=$true; retired=$false}
    $state = [pscustomobject]@{appExe='Tether.exe'; phase='switching'; tasks=@(
        [pscustomobject]@{name='node'; path='\'; enabled=$true}
        [pscustomobject]@{name='watchdog'; path='\'; enabled=$true}
        [pscustomobject]@{name='retired'; path='\'; enabled=$false}
    )}
    try { Disable-StartupTasks $state 'journal'; throw 'Accepted failed task disable' }
    catch {
        $expected = if ($restoreDenied) {'TETHER_MIGRATION_LEGACY_TASK_RESTORE_FAILED'} else {'TETHER_MIGRATION_LEGACY_TASK_DISABLE_FAILED'}
        Expect $_.Exception.Message $expected
    }
    $expectedCalls = if ($restoreDenied) {'disable:node,disable:watchdog,enable:node,reopen:Tether.exe'}
        else {'disable:node,disable:watchdog,enable:node,journal:rolled_back,reopen:Tether.exe'}
    Expect ($script:calls -join ',') $expectedCalls
    Expect $script:enabled.watchdog $true
    Expect $script:enabled.retired $false
}

function App-Processes($Path) { if (!$script:appExited) { [pscustomobject]@{ProcessId=200} } }
function Start-Sleep($Milliseconds) { $script:appExited = $true }
Wait-AppShutdown 'Tether.exe' 200 -Notify
`
  const powershell = path.join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  const migrationScript = fileURLToPath(new URL('../desktop/migrate-standalone-node.ps1', import.meta.url))
  const output = execFileSync(powershell, [
    '-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')
  ], { encoding: 'utf8', windowsHide: true, timeout: 15000,
    env: { ...process.env, TETHER_MIGRATION_TEST_SCRIPT: migrationScript } })
  assert.equal(output.trim(), 'TETHER_MIGRATION_READY')
})
