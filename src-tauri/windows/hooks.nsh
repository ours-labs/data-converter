!macro NSIS_HOOK_PREINSTALL
  ReadRegStr $0 SHCTX "${UNINSTKEY}" "MainBinaryName"
  ${If} $0 == "pgcsv-desktop.exe"
  ${AndIf} ${FileExists} "$INSTDIR\pgcsv-desktop.exe"
    !insertmacro CheckIfAppIsRunning "$INSTDIR\pgcsv-desktop.exe" "${PRODUCTNAME}"
  ${EndIf}
!macroend

!macro NSIS_HOOK_POSTINSTALL
  ; The Finish-page option controls creation of a new desktop shortcut.
  ; Retarget an existing product shortcut even when that option is off.
  ${If} $OldMainBinaryName == "pgcsv-desktop.exe"
    !insertmacro IsShortcutTarget "$DESKTOP\${PRODUCTNAME}.lnk" "$INSTDIR\pgcsv-desktop.exe"
    Pop $0
    ${If} $0 = 1
      !insertmacro SetShortcutTarget "$DESKTOP\${PRODUCTNAME}.lnk" "$INSTDIR\${MAINBINARYNAME}.exe"
    ${EndIf}
  ${EndIf}
  nsExec::ExecToStack '"$INSTDIR\odc.exe" __path add'
  Pop $0
  Pop $1
  ${If} $0 != 0
    MessageBox MB_ICONEXCLAMATION "Command registration failed. You can run odc.exe from the installation folder."
  ${EndIf}
  SendMessage ${HWND_BROADCAST} ${WM_SETTINGCHANGE} 0 "STR:Environment" /TIMEOUT=5000
!macroend

!macro NSIS_HOOK_PREUNINSTALL
  nsExec::ExecToStack '"$INSTDIR\odc.exe" __path remove'
  Pop $0
  Pop $1
  ${If} $0 != 0
    MessageBox MB_ICONEXCLAMATION "Could not remove the command PATH entry. Remove only this application's folder from your user PATH."
  ${EndIf}
  Delete "$INSTDIR\.path-added"
  SendMessage ${HWND_BROADCAST} ${WM_SETTINGCHANGE} 0 "STR:Environment" /TIMEOUT=5000
!macroend
