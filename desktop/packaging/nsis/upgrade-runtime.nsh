; Old uninstallers rename every file. After the app exits, move the two
; shipped dependency trees into this installer's private temporary directory.
; On locked files or a different volume, use the standard uninstaller.
Var TetherStagedModules

!macro TetherRequirePlainDirectory DIR SKIP
  System::Call 'kernel32::GetFileAttributesW(w "${DIR}") i.r0'
  IntOp $0 $0 & 0x410
  IntCmp $0 16 0 ${SKIP} ${SKIP}
!macroend

!macro TetherStageModules NAME
  !insertmacro TetherRequirePlainDirectory "$1\${NAME}" skip_${NAME}
  !insertmacro TetherRequirePlainDirectory "$1\${NAME}\node_modules" skip_${NAME}
  ClearErrors
  Rename "$1\${NAME}\node_modules" "$PLUGINSDIR\tether-old-${NAME}"
  IfErrors skip_${NAME}
  StrCpy $TetherStagedModules "1"
  skip_${NAME}:
!macroend

!macro TetherStageLegacyRuntime
  StrCpy $TetherStagedModules ""
  ${If} ${Silent}
  ${AndIf} ${isUpdated}
  ${AndIf} $installMode == "CurrentUser"
  ${AndIf} ${FileExists} "$INSTDIR\resources\app.asar"
  ${AndIf} ${FileExists} "$INSTDIR\${UNINSTALL_FILENAME}"
    Push $0
    Push $1
    StrCpy $1 "$INSTDIR\resources\tether-runtime\components"
    !insertmacro TetherRequirePlainDirectory "$INSTDIR\resources" stage_done
    !insertmacro TetherRequirePlainDirectory "$INSTDIR\resources\tether-runtime" stage_done
    !insertmacro TetherRequirePlainDirectory "$1" stage_done
    !insertmacro TetherStageModules dsh
    !insertmacro TetherStageModules meshcentral
    stage_done:
    Pop $1
    Pop $0
    ClearErrors
  ${EndIf}
!macroend

!macro TetherRestoreModules NAME
  ${If} ${FileExists} "$PLUGINSDIR\tether-old-${NAME}\."
    CreateDirectory "$INSTDIR\resources\tether-runtime\components\${NAME}"
    Rename "$PLUGINSDIR\tether-old-${NAME}" "$INSTDIR\resources\tether-runtime\components\${NAME}\node_modules"
  ${EndIf}
!macroend

!macro TetherCheckLegacyRuntime
  StrCmp $TetherStagedModules "1" 0 check_done
  StrCpy $TetherStagedModules ""
  IfErrors restore_modules
  StrCmp $R0 0 0 restore_modules
  IfFileExists "$INSTDIR\resources\app.asar" restore_modules check_done
  restore_modules:
    !insertmacro TetherRestoreModules dsh
    !insertmacro TetherRestoreModules meshcentral
    SetErrorLevel 2
    Quit
  check_done:
!macroend
