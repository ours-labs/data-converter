!include "nsDialogs.nsh"

Var OdcNoticeLang
Var OdcNoticeCheck
Var OdcNextButton
Var OdcBackButton
Var OdcNoticeHeading
Var OdcLanguageLabel
Var OdcSummary
Var OdcLanguage
Var OdcReaderTopic
Var OdcReaderLanguage
Var OdcReaderButton
Var OdcReaderProcess
Var OdcTerms
Var OdcImportant
Var OdcData
Var OdcLicence

Function OdcPreuseUnpack
  InitPluginsDir
  Push $OUTDIR
  SetOutPath "$PLUGINSDIR"
  File /oname=odc-preuse.exe "@odc-exe@"
  Pop $OUTDIR
FunctionEnd

; Run before installer sections and before maintenance can remove an existing version.
Function OdcPreuseCheckUnattended
  ${If} ${Silent}
  ${OrIf} $PassiveMode = 1
    Call OdcPreuseUnpack
    nsExec::ExecToStack '"$PLUGINSDIR\odc-preuse.exe" __consent_status'
    Pop $0
    Pop $1
    ${If} $0 = 1
      DetailPrint "Review the current important information in the interactive installer."
      SetErrorLevel 9
      Quit
    ${ElseIf} $0 != 0
      DetailPrint "Could not start the Windows acknowledgement check."
      SetErrorLevel 10
      Quit
    ${EndIf}
  ${EndIf}
FunctionEnd

Function OdcPreuseToggle
  Pop $0
  ${NSD_GetState} $OdcNoticeCheck $0
  EnableWindow $OdcNextButton $0
FunctionEnd

Function OdcPreuseReaderError
  ${If} $OdcReaderLanguage == "ja"
    MessageBox MB_OK|MB_ICONSTOP "文書を表示できませんでした。"
  ${Else}
    MessageBox MB_OK|MB_ICONSTOP "Could not display the document."
  ${EndIf}
FunctionEnd

Function OdcPreuseStartReader
  ; The wizard keeps pumping messages. The timer owns the disabled state,
  ; including launch failure or unexpected termination of the reader process.
  EnableWindow $HWNDPARENT 0
  System::Call 'user32::IsWindowEnabled(p $HWNDPARENT)i.r4'
  ${If} $4 != 0
    StrCpy $4 1
    Return
  ${EndIf}
  ; Tauri invokes the x86 Unicode NSIS compiler. STARTUPINFOW is 68 bytes.
  !if ${NSIS_PTR_SIZE} != 4
    !error "Verify the pre-use reader STARTUPINFOW layout for this NSIS target"
  !endif
  ; GPTR = GMEM_FIXED | GMEM_ZEROINIT. Windows requires unused fields to be zero.
  System::Call 'kernel32::GlobalAlloc(i 0x40, p 68)p.r1'
  System::Call 'kernel32::GlobalAlloc(i 0x40, p 16)p.r2'
  StrCpy $4 1
  ${If} $1 P<> 0
  ${AndIf} $2 P<> 0
    System::Call '*$1(i 68)'
    StrCpy $3 '"$PLUGINSDIR\odc-preuse.exe" __preuse_reader $HWNDPARENT $OdcReaderLanguage $OdcReaderTopic'
    ; CREATE_NO_WINDOW. Provide the absolute application name separately.
    System::Call 'kernel32::CreateProcessW(w "$PLUGINSDIR\odc-preuse.exe", w r3, p 0, p 0, i 0, i 0x08000000, p 0, p 0, p r1, p r2)i.r3'
    ${If} $3 != 0
      System::Call '*$2(p .r0, p .r3)'
      StrCpy $OdcReaderProcess $0
      System::Call 'kernel32::CloseHandle(p r3)'
      StrCpy $4 0
    ${EndIf}
  ${EndIf}
  System::Call 'kernel32::GlobalFree(p r2)'
  System::Call 'kernel32::GlobalFree(p r1)'
FunctionEnd

Function OdcPreuseWatchReader
  ${If} $OdcReaderTopic == ""
    Return
  ${EndIf}
  ${If} $OdcReaderProcess P= 0
    ; Do not disable the wizard unless the timer is already dispatching.
    Call OdcPreuseStartReader
    ${If} $4 = 0
      Return
    ${EndIf}
  ${Else}
    System::Call 'kernel32::WaitForSingleObject(p $OdcReaderProcess, i 0)i.r0'
    ${If} $0 = 258 ; WAIT_TIMEOUT
      Return
    ${EndIf}
    StrCpy $4 1
    ${If} $0 = 0 ; WAIT_OBJECT_0
      System::Call 'kernel32::GetExitCodeProcess(p $OdcReaderProcess, *i .r4)i.r0'
      ${If} $0 = 0
        StrCpy $4 1
      ${EndIf}
    ${EndIf}
    System::Call 'kernel32::CloseHandle(p $OdcReaderProcess)'
    StrCpy $OdcReaderProcess 0
  ${EndIf}
  GetFunctionAddress $0 OdcPreuseWatchReader
  nsDialogs::KillTimer $0
  StrCpy $OdcReaderTopic ""
  EnableWindow $HWNDPARENT 1
  System::Call 'user32::SetActiveWindow(p $HWNDPARENT)'
  System::Call 'user32::SetFocus(p $OdcReaderButton)'
  ${If} $4 != 0
    Call OdcPreuseReaderError
  ${EndIf}
FunctionEnd

!macro OdcPreuseReader Control Document
Function OdcPreuseRead${Control}
  Pop $0
  ${If} $OdcReaderProcess P= 0
    StrCpy $OdcReaderButton $0
    StrCpy $OdcReaderTopic "${Document}"
    StrCpy $OdcReaderLanguage $OdcLanguage
    GetFunctionAddress $0 OdcPreuseWatchReader
    nsDialogs::CreateTimer $0 50
  ${EndIf}
FunctionEnd
!macroend
!insertmacro OdcPreuseReader Terms terms
!insertmacro OdcPreuseReader Important important
!insertmacro OdcPreuseReader Data data
!insertmacro OdcPreuseReader Licence licence

Function OdcPreuseSetLanguage
  ${NSD_CB_GetSelectionIndex} $OdcNoticeLang $0
  ${If} $0 = 1
    StrCpy $OdcLanguage "ja"
    ${NSD_SetText} $OdcNoticeHeading "ご利用前の重要事項"
    ${NSD_SetText} $OdcLanguageLabel "言語"
    ${NSD_SetText} $OdcSummary "@summary-ja@"
    ${NSD_SetText} $OdcTerms "利用規約を読む"
    ${NSD_SetText} $OdcImportant "重要事項の全文"
    ${NSD_SetText} $OdcData "データの取扱い"
    ${NSD_SetText} $OdcLicence "ライセンス"
    ${NSD_SetText} $OdcNoticeCheck "利用規約に同意し、重要事項を確認しました。"
    ${NSD_SetText} $OdcNextButton "次へ"
  ${Else}
    StrCpy $OdcLanguage "en"
    ${NSD_SetText} $OdcNoticeHeading "Before you begin"
    ${NSD_SetText} $OdcLanguageLabel "Language"
    ${NSD_SetText} $OdcSummary "@summary-en@"
    ${NSD_SetText} $OdcTerms "Terms"
    ${NSD_SetText} $OdcImportant "Important information"
    ${NSD_SetText} $OdcData "Data handling"
    ${NSD_SetText} $OdcLicence "Licenses"
    ${NSD_SetText} $OdcNoticeCheck "I agree to the Terms and have reviewed the important information."
    ${NSD_SetText} $OdcNextButton "Next"
  ${EndIf}
FunctionEnd

Function OdcPreuseLanguageChanged
  Pop $0
  Call OdcPreuseSetLanguage
FunctionEnd

Function OdcPreuseShow
  ${If} $PassiveMode = 1
    Abort
  ${EndIf}
  Call OdcPreuseUnpack
  nsExec::ExecToStack '"$PLUGINSDIR\odc-preuse.exe" __consent_status'
  Pop $0
  Pop $1
  ${If} $0 = 0
    Abort
  ${ElseIf} $0 != 1
    MessageBox MB_OK|MB_ICONSTOP "Could not start the Windows acknowledgement check. / Windowsの確認処理を起動できませんでした。"
    SetErrorLevel 10
    Quit
  ${EndIf}

  nsDialogs::Create 1018
  Pop $0
  ${If} $0 == "error"
    SetErrorLevel 10
    Quit
  ${EndIf}
  GetDlgItem $OdcNextButton $HWNDPARENT 1
  GetDlgItem $OdcBackButton $HWNDPARENT 3
  ShowWindow $OdcBackButton ${SW_HIDE}
  EnableWindow $OdcNextButton 0
  ; Use the custom page client height, which is smaller than the outer wizard.
  ${NSD_CreateLabel} 0 2% 52% 11% "Before you begin"
  Pop $OdcNoticeHeading
  ${NSD_CreateLabel} 53% 2% 16% 11% "Language"
  Pop $OdcLanguageLabel
  ${NSD_CreateDropList} 70% 0% 30% 32% ""
  Pop $OdcNoticeLang
  ${NSD_CB_AddString} $OdcNoticeLang "English"
  ${NSD_CB_AddString} $OdcNoticeLang "日本語"
  ${NSD_CB_SelectString} $OdcNoticeLang "English"
  ${NSD_OnChange} $OdcNoticeLang OdcPreuseLanguageChanged
  ${NSD_CreateLabel} 0 13% 100% 31% ""
  Pop $OdcSummary
  ${NSD_CreateButton} 0 44% 49% 10% ""
  Pop $OdcTerms
  ${NSD_OnClick} $OdcTerms OdcPreuseReadTerms
  ${NSD_CreateButton} 51% 44% 49% 10% ""
  Pop $OdcImportant
  ${NSD_OnClick} $OdcImportant OdcPreuseReadImportant
  ${NSD_CreateButton} 0 55% 49% 10% ""
  Pop $OdcData
  ${NSD_OnClick} $OdcData OdcPreuseReadData
  ${NSD_CreateButton} 51% 55% 49% 10% ""
  Pop $OdcLicence
  ${NSD_OnClick} $OdcLicence OdcPreuseReadLicence
  ${NSD_CreateCheckbox} 0 85% 100% 15% ""
  Pop $OdcNoticeCheck
  ${NSD_OnClick} $OdcNoticeCheck OdcPreuseToggle
  StrCpy $OdcReaderTopic ""
  StrCpy $OdcReaderProcess 0
  Call OdcPreuseSetLanguage
  nsDialogs::Show
FunctionEnd

Function OdcPreuseLeave
  ${NSD_GetState} $OdcNoticeCheck $0
  ${If} $0 != ${BST_CHECKED}
    Abort
  ${EndIf}
  nsExec::ExecToStack '"$PLUGINSDIR\odc-preuse.exe" consent accept @odc-version@ --lang $OdcLanguage --non-interactive'
  Pop $0
  Pop $1
  ${If} $0 != 0
    MessageBox MB_OK|MB_ICONSTOP "Could not save your acknowledgement. / 確認を保存できませんでした。"
    Abort
  ${EndIf}
  ShowWindow $OdcBackButton ${SW_SHOW}
FunctionEnd
