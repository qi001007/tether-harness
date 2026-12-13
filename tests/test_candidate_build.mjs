import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { builderTargetArgs, candidateBuilderEnv, macImageRetryPath, pruneManagedCandidateOutputs, replaceCandidateOutputSetting, verifyCandidatePlugin, writeCandidateOwnershipMarker } from '../desktop/packaging/build-candidate.mjs'

const root = new URL('../', import.meta.url)
// macOS aliases /var to /private/var. Start from the physical temp directory
// so these fixtures exercise links inside each run, not an OS-level alias.
const tempRoot = realpathSync.native(os.tmpdir())
const read = path => readFileSync(new URL(path, root), 'utf8')
const buildScript = read('desktop/packaging/build-candidate.mjs')
const require = createRequire(import.meta.url)
const { prepareWindowsNsisTemplates } = require('../desktop/packaging/build-windows-nsis.cjs')
const checkPackagedRuntime = require('../desktop/packaging/check-packaged-runtime.cjs')

/** Plain (non-glob, non-exclusion) entries of the electron-builder `files` list. */
function listedPackagedFiles() {
  const listed = new Set()
  let inFiles = false
  for (const line of read('desktop/packaging/electron-builder.yml').split(/\r?\n/)) {
    if (/^\S/.test(line)) {
      inFiles = /^files:/.test(line)
      continue
    }
    if (!inFiles) continue
    const entry = /^\s+-\s+['"]?([^'"\s]+)['"]?\s*$/.exec(line)
    if (entry && !entry[1].startsWith('!')) listed.add(entry[1])
  }
  return listed
}

test('unsigned CI omits empty certificate options while signed builds keep theirs', () => {
  const source = { SIGN: '0', CSC_LINK: '', APPLE_ID: '', PATH: '/bin' }
  const unsigned = candidateBuilderEnv(source)
  assert.deepEqual(unsigned, { SIGN: '0', PATH: '/bin', CSC_IDENTITY_AUTO_DISCOVERY: 'false' })
  assert.equal(source.CSC_LINK, '')
  const signed = { SIGN: '1', CSC_LINK: 'fixture.p12', CSC_KEY_PASSWORD: '' }
  assert.deepEqual(candidateBuilderEnv(signed), signed)
})

test('candidate APP, Node and plugin versions are synchronized', () => {
  const manifest = JSON.parse(read('version.json'))
  const appPackage = JSON.parse(read('apps/tether-app/package.json'))
  const appLock = JSON.parse(read('apps/tether-app/package-lock.json'))

  assert.match(manifest.components.app, /^\d+\.\d+\.\d+$/)
  assert.equal(manifest.components.node, manifest.components.app)
  assert.equal(manifest.components.plugin, manifest.components.app)
  assert.equal(appPackage.version, manifest.components.app)
  assert.equal(appLock.version, manifest.components.app)
  assert.equal(appLock.packages[''].version, manifest.components.app)
})

test('candidate builder validates manifest semver and synchronized versions', () => {
  assert.match(buildScript, /const expectedVersion = version\.components\?\.app/)
  assert.match(buildScript, /semverPattern\.test\(expectedVersion\)/)
  assert.match(buildScript, /appPackage\.version !== expectedVersion \|\| version\.components\?\.node !== expectedVersion/)
  assert.match(buildScript, /version\.components\?\.plugin !== expectedVersion/)
})

test('candidate packaging verifies the local plugin archive against its metadata', t => {
  const directory = mkdtempSync(path.join(tempRoot, 'tether-candidate-plugin-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const asset = 'tether-plugin-1.0.0.zip'
  const bytes = Buffer.from('local plugin ZIP')
  writeFileSync(path.join(directory, asset), bytes)
  writeFileSync(path.join(directory, 'asset.json'), JSON.stringify({
    component: 'Tether DSH plugin', version: '1.0.0', asset,
    size: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex'),
  }))
  verifyCandidatePlugin(directory, '1.0.0')
  writeFileSync(path.join(directory, asset), Buffer.alloc(bytes.length))
  assert.throws(() => verifyCandidatePlugin(directory, '1.0.0'), /differs from asset.json/)
})

test('candidate packaging defaults to the stable Electron feed', () => {
  assert.match(buildScript, /const channel = process.env.TETHER_RELEASE_CHANNEL \|\| 'stable'/)
  assert.match(read('desktop/packaging/electron-builder.yml'), /^    channel: latest$/m)
})

test('candidate output and runtime guards use the isolated versioned scratch root', () => {
  assert.match(buildScript, /\.scratch\/tether-desktop-candidates\/\$\{expectedVersion\}/)
  assert.match(read('desktop/packaging/electron-builder.yml'), /output: \.scratch\/tether-desktop-candidates\/\d+\.\d+\.\d+/)
  assert.match(buildScript, /lstatSync\(output\).*?Candidate output already exists/s)
  assert.match(buildScript, /path\.dirname\(managedOutputParent\) !== allowedOutputParent/)
})

test('candidate builder rewrites the versioned base output for the active candidate', () => {
  const baseConfig = 'directories:\n  output: .scratch/tether-desktop-candidates/0.5.4\n'
  assert.equal(replaceCandidateOutputSetting(baseConfig, 'D:/candidate/0.5.5/windows-x64'),
    'directories:\n  output: "D:/candidate/0.5.5/windows-x64"\n')
  assert.throws(() => replaceCandidateOutputSetting('directories:\n  output: dist\n', 'D:/candidate/0.5.5'),
    /electron-builder output setting changed unexpectedly/)
})

test('web build and desktop auth bundle markers are required before electron-builder', () => {
  const webBuildIndex = buildScript.indexOf("['run', 'build:web', '--prefix', 'packages/tether-ui']")
  const markerCheckIndex = buildScript.indexOf("'workbenchAuthStatus', 'authReady'")
  const electronBuilderIndex = buildScript.indexOf('const result = spawnSync(process.execPath, commandArgs')
  assert.ok(webBuildIndex >= 0 && markerCheckIndex > webBuildIndex && electronBuilderIndex > markerCheckIndex)
  assert.equal(buildScript.includes("'tether-desktop', '/oauth/callback'"), false)
})

test('builder pins the verified Electron package and distribution versions', () => {
  assert.match(buildScript, /const electronDist = path\.join\(path\.dirname\(electronPackagePath\), 'dist'\)/)
  assert.match(buildScript, /\.trim\(\)\.replace\(\/\^v\/, ''\)/)
  assert.match(buildScript, /electronDistVersion !== electronVersion/)
  assert.match(buildScript, /electronVersion: \$\{electronVersion\}\\nelectronDist: "\$\{electronDist/)
})

test('desktop OIDC helper is included in the packaged application', () => {
  assert.match(read('desktop/packaging/electron-builder.yml'), /^  - oidc-auth\.js$/m)
})

test('only a busy macOS image detach can reuse the matching completed app bundle', t => {
  const output = mkdtempSync(path.join(tempRoot, 'tether-dmg-'))
  t.after(() => rmSync(output, { recursive: true, force: true }))
  const log = 'dmgbuild.core.DMGError: Unable to detach device cleanly: hdiutil: couldn\'t eject "disk2" - Resource busy'
  for (const [arch, dir] of [['x64', 'mac'], ['arm64', 'mac-arm64']]) {
    const app = path.join(output, dir, 'Tether.app')
    assert.equal(macImageRetryPath(output, arch, log), null)
    mkdirSync(path.join(app, 'Contents'), { recursive: true })
    writeFileSync(path.join(app, 'Contents', 'Info.plist'), '<plist/>')
    assert.equal(macImageRetryPath(output, arch, log), app)
    assert.equal(macImageRetryPath(output, arch, 'signing failed: Resource busy'), null)
  }
})

test('candidate builder uses NSIS on Windows and keeps Linux and macOS targets', () => {
  assert.deepEqual(builderTargetArgs('windows'), ['--win', 'nsis'])
  assert.deepEqual(builderTargetArgs('linux'), ['--linux', 'AppImage', 'deb'])
  assert.deepEqual(builderTargetArgs('macos'), ['--mac', 'dmg', 'zip'])

  const builderConfig = read('desktop/packaging/electron-builder.yml')
  const artifactTemplate = builderConfig.match(/^artifactName: (.+)$/m)?.[1]
  assert.equal(artifactTemplate, 'Tether-${version}-${os}-${arch}.${ext}')
  assert.equal(artifactTemplate
    .replace('${version}', '0.5.3')
    .replace('${os}', 'win')
    .replace('${arch}', 'x64')
    .replace('${ext}', 'exe'), 'Tether-0.5.3-win-x64.exe')
  assert.match(buildScript, /const artifactSuffixes = \['\.exe'/)
})

test('Windows staging moves resources before the copy and keeps the original NSIS templates', (t) => {
  const fixture = mkdtempSync(path.join(tempRoot, 'tether-nsis-'))
  t.after(() => rmSync(fixture, { recursive: true, force: true }))
  const upstream = path.join(fixture, 'upstream')
  const patched = path.join(fixture, 'patched')
  mkdirSync(path.join(upstream, 'include'), { recursive: true })
  const copy = '    CopyFiles /SILENT "$PLUGINSDIR\\7z-out\\*" $OUTDIR'
  const extract = 'include/extractAppPackage.nsh'
  const upstreamExtract = [
    '  Push $OUTDIR',
    '  CreateDirectory "$PLUGINSDIR\\7z-out"',
    '  ClearErrors',
    '  SetOutPath "$PLUGINSDIR\\7z-out"',
    copy,
    '    RMDir /r "$PLUGINSDIR\\7z-out"',
    '  AbortExtract7za:',
    '    Quit',
    '  DoneExtract7za:',
  ].join('\n')
  writeFileSync(path.join(upstream, extract), upstreamExtract)
  writeFileSync(path.join(upstream, 'installSection.nsh'), '!insertmacro uninstallOldVersion SHELL_CONTEXT\n')
  writeFileSync(path.join(upstream, 'include/installUtil.nsh'), '  Var /GLOBAL rootKey_uninstallResult\n')

  prepareWindowsNsisTemplates(upstream, patched)
  assert.equal(readFileSync(path.join(upstream, extract), 'utf8'), upstreamExtract)
  const patchedExtract = readFileSync(path.join(patched, extract), 'utf8')
  const stageIndex = patchedExtract.indexOf('kernel32::CreateDirectoryW')
  assert.ok(patchedExtract.includes('StrCpy $R0 "$R0\\.u"'))
  assert.ok(patchedExtract.includes('${If} $R1 == 1'))
  const moveIndex = patchedExtract.indexOf('Rename "$R2\\resources" "$OUTDIR\\resources"')
  const copyIndex = patchedExtract.indexOf('CopyFiles /SILENT "$R2\\*" $OUTDIR')
  assert.ok(stageIndex >= 0 && moveIndex > stageIndex && copyIndex > moveIndex)
  assert.match(readFileSync(path.join(patched, 'installSection.nsh'), 'utf8'), /TetherStageLegacyRuntime[\s\S]*uninstallOldVersion SHELL_CONTEXT/)
  assert.match(readFileSync(path.join(patched, 'include/installUtil.nsh'), 'utf8'), /TetherCheckLegacyRuntime[\s\S]*Var \/GLOBAL rootKey_uninstallResult/)
})

test('builder diagnostic configuration files are omitted from candidate hashes', () => {
  assert.match(buildScript, /entry\.name === 'builder-debug\.yml'/)
  assert.match(buildScript, /entry\.name === 'builder-effective-config\.yaml'/)
})

test('candidate output marker records a platform-independent owning run path', () => {
  const root = mkdtempSync(path.join(tempRoot, 'tether-candidate-marker-'))
  try {
    const run = path.join(root, 'r11')
    mkdirSync(run)
    const markerPath = writeCandidateOwnershipMarker({
      outputParent: run, version: '0.5.3'
    })
    const marker = JSON.parse(readFileSync(markerPath, 'utf8'))
    assert.equal(marker.format, 'tether-candidate-output')
    assert.equal(marker.version, '0.5.3')
    assert.equal(Object.hasOwn(marker, 'platform'), false)
    assert.equal(marker.path, path.resolve(run))
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('same legal candidate run marker is reusable by multiple platform builds', () => {
  const root = mkdtempSync(path.join(tempRoot, 'tether-candidate-multiplatform-'))
  try {
    const run = path.join(root, 'r11')
    mkdirSync(run)
    const windowsMarker = writeCandidateOwnershipMarker({ outputParent: run, version: '0.5.3' })
    const linuxMarker = writeCandidateOwnershipMarker({ outputParent: run, version: '0.5.3' })

    assert.equal(linuxMarker, windowsMarker)
    assert.deepEqual(JSON.parse(readFileSync(linuxMarker, 'utf8')), {
      format: 'tether-candidate-output', version: '0.5.3', path: path.resolve(run)
    })
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('successful candidate cleanup removes only older valid direct-child runs', () => {
  const root = mkdtempSync(path.join(tempRoot, 'tether-candidate-prune-'))
  try {
    const addRun = (name, marker = {}) => {
      const run = path.join(root, name)
      mkdirSync(run)
      writeFileSync(path.join(run, '.tether-candidate-owner.json'), JSON.stringify({
        format: 'tether-candidate-output', version: '0.5.3', platform: 'windows-x64', path: run, ...marker
      }))
      return run
    }
    const oldRun = addRun('r5')
    const recentRun = addRun('r10')
    const currentRun = addRun('r11')
    const otherPlatformRun = addRun('r12', { platform: 'linux-x64' })
    const oldVersionRun = addRun('old-version-run', { version: '0.5.1' })
    addRun('wrong-format', { format: 'other' })
    addRun('wrong-version', { version: 'latest' })
    addRun('wrong-path', { path: path.join(root, 'elsewhere') })
    mkdirSync(path.join(root, 'unmarked'))
    mkdirSync(path.join(root, 'runtime'))

    const base = new Date(1_800_000_000_000)
    for (const [index, run] of [oldRun, oldVersionRun, recentRun, currentRun, otherPlatformRun].entries()) {
      const timestamp = new Date(base.getTime() + index * 1000)
      utimesSync(path.join(run, '.tether-candidate-owner.json'), timestamp, timestamp)
    }
    const removed = pruneManagedCandidateOutputs({
      allowedOutputParent: root, currentOutputParent: currentRun,
      version: '0.5.3'
    })

    assert.deepEqual(removed, [recentRun, oldVersionRun, oldRun])
    assert.deepEqual(readdirSync(root).sort(), [
      'r11', 'r12', 'runtime', 'unmarked', 'wrong-format', 'wrong-path', 'wrong-version'
    ])
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('ownership marker creation refuses unmarked data and rejects marker links', () => {
  const root = mkdtempSync(path.join(tempRoot, 'tether-candidate-marker-safe-'))
  try {
    const unmarked = path.join(root, 'unmarked')
    mkdirSync(unmarked)
    writeFileSync(path.join(unmarked, 'keep.txt'), 'keep')
    assert.throws(() => writeCandidateOwnershipMarker({ outputParent: unmarked, version: '0.5.3' }))
    assert.equal(readdirSync(unmarked).includes('.tether-candidate-owner.json'), false)

    const linkedRun = path.join(root, 'linked-run')
    const markerTarget = path.join(root, 'marker-target')
    mkdirSync(linkedRun)
    mkdirSync(markerTarget)
    writeFileSync(path.join(markerTarget, 'keep.txt'), 'keep')
    const markerPath = path.join(linkedRun, '.tether-candidate-owner.json')
    symlinkSync(markerTarget, markerPath, process.platform === 'win32' ? 'junction' : 'dir')

    assert.throws(() => writeCandidateOwnershipMarker({ outputParent: linkedRun, version: '0.5.3' }))
    assert.deepEqual(pruneManagedCandidateOutputs({
      allowedOutputParent: root, currentOutputParent: path.join(root, 'current'), version: '0.5.3'
    }), [])
    assert.equal(readFileSync(path.join(markerTarget, 'keep.txt'), 'utf8'), 'keep')
    assert.equal(readdirSync(root).includes('linked-run'), true)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('candidate cleanup never follows a linked or reparse-point directory', () => {
  const root = mkdtempSync(path.join(tempRoot, 'tether-candidate-link-'))
  try {
    const target = path.join(root, 'target')
    mkdirSync(target)
    writeFileSync(path.join(target, '.tether-candidate-owner.json'), JSON.stringify({
      format: 'tether-candidate-output', version: '0.5.3', platform: 'windows-x64', path: target
    }))
    const link = path.join(root, 'linked-old-run')
    symlinkSync(target, link, process.platform === 'win32' ? 'junction' : 'dir')

    assert.deepEqual(pruneManagedCandidateOutputs({
      allowedOutputParent: root, currentOutputParent: path.join(root, 'current'),
      version: '0.5.3'
    }), [])
    assert.equal(readdirSync(target).includes('.tether-candidate-owner.json'), true)
    assert.equal(readdirSync(root).includes('linked-old-run'), true)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('repeated failed candidate runs converge to current plus the latest managed run', () => {
  const root = mkdtempSync(path.join(tempRoot, 'tether-candidate-failed-runs-'))
  try {
    const names = ['r10', 'r11', 'r12', 'r13', 'r14']
    for (const [index, name] of names.entries()) {
      const run = path.join(root, name)
      mkdirSync(run)
      const marker = writeCandidateOwnershipMarker({ outputParent: run, version: '0.5.3' })
      pruneManagedCandidateOutputs({
        allowedOutputParent: root, currentOutputParent: run, version: '0.5.3'
      })
      const timestamp = new Date(1_900_000_000_000 + index * 1000)
      utimesSync(marker, timestamp, timestamp)
      writeFileSync(path.join(run, 'partial-output.bin'), `failed-${name}`)
    }

    assert.deepEqual(readdirSync(root).sort(), ['r13', 'r14'])
    assert.equal(readFileSync(path.join(root, 'r14', '.tether-candidate-owner.json'), 'utf8').includes('0.5.3'), true)
    assert.equal(readFileSync(path.join(root, 'r14', 'partial-output.bin'), 'utf8'), 'failed-r14')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('default candidate root is never treated as a managed run', () => {
  const root = mkdtempSync(path.join(tempRoot, 'tether-candidate-root-'))
  try {
    mkdirSync(path.join(root, 'windows-x64'))
    assert.deepEqual(pruneManagedCandidateOutputs({
      allowedOutputParent: root, currentOutputParent: root,
      version: '0.5.3'
    }), [])
    assert.deepEqual(readdirSync(root), ['windows-x64'])
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('candidate run ownership and pruning happen before heavy builds', () => {
  const markerIndex = buildScript.indexOf('writeCandidateOwnershipMarker({ outputParent: managedOutputParent')
  const cleanupIndex = buildScript.indexOf('pruneManagedCandidateOutputs({', markerIndex)
  const webBuildIndex = buildScript.indexOf("['run', 'build:web', '--prefix', 'packages/tether-ui']")
  const builderIndex = buildScript.indexOf('const result = spawnSync(process.execPath, commandArgs')
  const pathCheckIndex = buildScript.indexOf('if (!pathHasNoLinks(allowedOutputParent)')
  const directChildCheckIndex = buildScript.indexOf('path.dirname(managedOutputParent) !== allowedOutputParent')
  const outputCheckIndex = buildScript.indexOf('lstatSync(output)')
  assert.ok(markerIndex > 0 && cleanupIndex > markerIndex)
  assert.ok(pathCheckIndex > 0 && markerIndex > pathCheckIndex)
  assert.ok(directChildCheckIndex > 0 && markerIndex > directChildCheckIndex)
  assert.ok(outputCheckIndex > 0 && markerIndex > outputCheckIndex)
  assert.ok(webBuildIndex > cleanupIndex && builderIndex > webBuildIndex)
})

// 0.5.14 shipped an app.asar without data-maintenance.js: main.js requires it on
// startup, but the electron-builder `files` whitelist is hand-maintained and was
// never updated. Resolve the real require graph instead of restating the list.
test('every main-process module reachable from the app entry points is packaged', () => {
  const appFiles = readdirSync(new URL('apps/tether-app/', root))
  const listed = listedPackagedFiles()
  assert.ok(listed.has('main.js'), 'electron-builder files list must include main.js')

  const resolve = (from, specifier) => {
    const base = path.posix.normalize(path.posix.join(path.posix.dirname(from), specifier))
    return [base, `${base}.js`, `${base}.json`, `${base}/index.js`].find(candidate => appFiles.includes(candidate))
  }
  const reachable = new Set()
  const queue = ['main.js', 'preload.js']
  while (queue.length) {
    const current = queue.shift()
    if (reachable.has(current)) continue
    reachable.add(current)
    const source = read(`apps/tether-app/${current}`)
    for (const match of source.matchAll(/require\(\s*['"](\.[^'"]+)['"]\s*\)/g)) {
      const resolved = resolve(current, match[1])
      assert.ok(resolved, `${current} requires an unresolved module: ${match[1]}`)
      queue.push(resolved)
    }
    // Child-process helpers are spawned by path, not required.
    for (const match of source.matchAll(/path\.join\(__dirname,\s*['"]([^'"]+\.js)['"]\)/g)) {
      assert.ok(appFiles.includes(match[1]), `${current} spawns an unknown module: ${match[1]}`)
      queue.push(match[1])
    }
  }

  const missing = [...reachable].filter(name => !listed.has(name))
  assert.deepEqual(missing, [], `electron-builder files list omits packaged modules: ${missing.join(', ')}`)
  assert.ok(reachable.has('data-maintenance.js'), 'main.js must still require ./data-maintenance')
})

/** Minimal readable asar: 16-byte size header, padded JSON tree, then contents. */
function writeFakeAsar(file, modules) {
  const entries = {}
  const bodies = []
  let offset = 0
  for (const name of modules) {
    const body = Buffer.from(`module.exports = ${JSON.stringify(name)}\n`)
    entries[name] = { size: body.length, offset: String(offset) }
    bodies.push(body)
    offset += body.length
  }
  const json = Buffer.from(JSON.stringify({ files: entries }))
  const paddedLength = Math.ceil(json.length / 8) * 8
  const headerSize = 8 + paddedLength
  const header = Buffer.alloc(16)
  header.writeUInt32LE(4, 0)
  header.writeUInt32LE(headerSize, 4)
  header.writeUInt32LE(headerSize - 4, 8)
  header.writeUInt32LE(json.length, 12)
  const padding = Buffer.alloc(paddedLength, 0x20)
  json.copy(padding)
  writeFileSync(file, Buffer.concat([header, padding, ...bodies]))
}

test('packaged runtime guard requires the Node directory flow, pnpm and listed asar modules', async () => {
  const workspace = mkdtempSync(path.join(tempRoot, 'tether-packaged-runtime-'))
  try {
    const resources = path.join(workspace, 'resources')
    const runtime = path.join(resources, 'tether-runtime')
    const required = [
      'tether-python.exe',
      'components/nodejs/node.exe',
      'components/dsh/node_modules/pnpm/bin/pnpm.mjs',
      'components/meshcentral/meshcentral.js',
      'components/meshagent/windows-x64/MeshService64.exe',
      'components/dsh/node_modules/@deepseek-ai/libreoffice-kit-win32-x64/bin/libreoffice-kit.exe',
      'components/dsh/node_modules/@deepseek-ai/libreoffice-kit/lib/cli.js',
      'components/libreoffice/System64/msvcp140_2.dll',
      'components/caddy/caddy.exe',
      'components/rclone/rclone.exe',
      'components/easytier/easytier-core.exe',
      'components/easytier/easytier-cli.exe'
    ]
    for (const relative of required) {
      mkdirSync(path.dirname(path.join(runtime, relative)), { recursive: true })
      writeFileSync(path.join(runtime, relative), 'fixture\n')
    }
    writeFileSync(path.join(runtime, 'components/nodejs/pnpm.json'), JSON.stringify({
      component: 'pnpm', version: '11.28.5', license: 'MIT', shim: 'pnpm.cmd',
      entry: '../dsh/node_modules/pnpm/bin/pnpm.mjs'
    }))
    writeFileSync(path.join(runtime, 'components/dsh/node_modules/pnpm/package.json'),
      JSON.stringify({ name: 'pnpm', version: '11.28.5', bin: { pnpm: 'bin/pnpm.mjs' } }))

    const nodeSource = path.join(resources, 'tether-source', 'tether', 'node')
    mkdirSync(nodeSource, { recursive: true })
    writeFileSync(path.join(nodeSource, 'console.html'), 'fixture\n')
    const directoryFlow = path.join(nodeSource, 'tether_dsh_directory_flow.js')
    const archive = path.join(resources, 'app.asar')
    const packaged = [...listedPackagedFiles()]
    writeFakeAsar(archive, packaged)
    const context = {
      appOutDir: resources, electronPlatformName: 'win32', arch: 1,
      packager: { getResourcesDir: appOutDir => appOutDir }
    }
    await assert.rejects(checkPackagedRuntime(context), /missing DSH directory flow/)
    writeFileSync(directoryFlow, 'fixture\n')
    await assert.rejects(checkPackagedRuntime(context), /missing Node migration script/)
    mkdirSync(path.join(resources, 'tools'))
    writeFileSync(path.join(resources, 'tools/migrate-standalone-node.ps1'), 'fixture\n')
    await assert.rejects(checkPackagedRuntime(context), /missing Node migration helper/)
    writeFileSync(path.join(resources, 'tools/standalone-node-helper.cjs'), 'fixture\n')
    await assert.rejects(checkPackagedRuntime(context), /missing pnpm launcher/)
    writeFileSync(path.join(runtime, 'components/nodejs/pnpm.cmd'), 'fixture\n')
    await assert.doesNotReject(checkPackagedRuntime(context))

    writeFakeAsar(archive, packaged.filter(name => name !== 'data-maintenance.js'))
    await assert.rejects(checkPackagedRuntime(context), /missing main-process module data-maintenance\.js/)
    writeFakeAsar(archive, packaged)

    writeFileSync(path.join(runtime, 'components/nodejs/pnpm.json'), JSON.stringify({
      component: 'pnpm', version: '11.28.5', license: 'MIT', shim: 'pnpm.cmd',
      entry: 'D:/DeepSeek Harness/pnpm.mjs'
    }))
    await assert.rejects(checkPackagedRuntime(context), /must stay inside the runtime/)
  } finally {
    rmSync(workspace, { recursive: true, force: true })
  }
})
