import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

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
