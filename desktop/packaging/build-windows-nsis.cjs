const { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } = require('node:fs')
const os = require('node:os')
const path = require('node:path')

function replaceExactly(template, anchor, replacement) {
  const [before, after, ...duplicates] = template.split(anchor)
  if (after === undefined || duplicates.length) {
    throw new Error(`Expected one electron-builder NSIS template line: ${anchor.trim()}`)
  }
  return before + replacement + after
}

function prepareWindowsNsisTemplates(source, destination) {
  cpSync(source, destination, { recursive: true })
  const patch = (relative, transform) => {
    const filename = path.join(destination, relative)
    const original = readFileSync(filename, 'utf8').replace(/\r\n/g, '\n')
    writeFileSync(filename, transform(original))
  }
  const before = (relative, anchor, lines) => patch(relative, template =>
    replaceExactly(template, anchor, [...lines, anchor].join('\n')))

  patch('include/extractAppPackage.nsh', template => {
    // Stage under the installation root so a directory move works across drives
    // and the files inherit the installation directory's access controls.
    const stages = [
      ['  Push $OUTDIR\n  CreateDirectory "$PLUGINSDIR\\7z-out"\n  ClearErrors\n  SetOutPath "$PLUGINSDIR\\7z-out"', [
        '  Push $R2',
        '  Push $OUTDIR',
        '  StrCpy $R2 "$PLUGINSDIR\\7z-out"',
        '  ; Nsis7z silently omits long names. Prefer a short, exclusively created',
        '  ; staging directory. Never reuse or clean an existing user directory.',
        '  ${IfNot} ${FileExists} "$OUTDIR\\resources"',
        '    GetFullPathName /SHORT $R0 "$OUTDIR"',
        '    ${If} $R0 == ""',
        '      StrCpy $R0 $OUTDIR',
        '    ${EndIf}',
        '    StrCpy $R0 "$R0\\.u"',
        '    System::Call \'kernel32::CreateDirectoryW(w R0, p 0) i.R1\'',
        '    ${If} $R1 == 1',
        '      StrCpy $R2 $R0',
        '    ${EndIf}',
        '  ${EndIf}',
        '  ClearErrors',
        '  SetOutPath "$R2"',
      ]],
      ['    CopyFiles /SILENT "$PLUGINSDIR\\7z-out\\*" $OUTDIR', [
        '    ${If} ${FileExists} "$R2\\resources\\app.asar"',
        '    ${AndIfNot} ${FileExists} "$OUTDIR\\resources"',
        '      Rename "$R2\\resources" "$OUTDIR\\resources"',
        '    ${EndIf}',
        '    ClearErrors',
        '    CopyFiles /SILENT "$R2\\*" $OUTDIR',
      ]],
      ['    RMDir /r "$PLUGINSDIR\\7z-out"', ['    RMDir /r "$R2"']],
      ['  AbortExtract7za:\n    Quit', ['  AbortExtract7za:', '    RMDir /r "$R2"', '    Pop $R2', '    Quit']],
      ['  DoneExtract7za:', [
        '  DoneExtract7za:',
        '    ${If} $R2 != "$PLUGINSDIR\\7z-out"',
        '      RMDir /r "$R2"',
        '    ${EndIf}',
        '    Pop $R2',
      ]],
    ]
    for (const [anchor, lines] of stages) {
      template = replaceExactly(template, anchor, lines.join('\n'))
    }
    return template
  })
  before('installSection.nsh', '!insertmacro uninstallOldVersion SHELL_CONTEXT', [
    '!ifmacrodef TetherStageLegacyRuntime',
    '  !insertmacro TetherStageLegacyRuntime',
    '!endif',
  ])
  before('include/installUtil.nsh', '  Var /GLOBAL rootKey_uninstallResult', [
    '  !ifmacrodef TetherCheckLegacyRuntime',
    '    !insertmacro TetherCheckLegacyRuntime',
    '  !endif',
  ])
}

if (require.main === module) {
  const [builderCli, ...args] = process.argv.slice(2)
  const builderRoot = path.dirname(builderCli)
  const nsis = require(require.resolve('app-builder-lib/out/targets/nsis/nsisUtil.js', { paths: [builderRoot] }))
  const templates = mkdtempSync(path.join(os.tmpdir(), 'tether-nsis-'))
  process.on('exit', () => rmSync(templates, { recursive: true, force: true }))
  prepareWindowsNsisTemplates(nsis.nsisTemplatesDir, templates)
  nsis.nsisTemplatesDir = templates
  process.argv = [process.execPath, builderCli, ...args]
  require(builderCli)
}

module.exports = { prepareWindowsNsisTemplates }
