!define MUI_LANGDLL_WINDOWTITLE "OpenMail"
!define MUI_LANGDLL_INFO "Please select a language. / 请选择安装语言"

Var OpenMailLocation

; Prefer the installation record, then the Windows Apps entry for this scope.
!macro OpenMailReadLocation
  ReadRegStr $OpenMailLocation SHELL_CONTEXT "${INSTALL_REGISTRY_KEY}" InstallLocation
  ${If} $OpenMailLocation == ""
    ReadRegStr $OpenMailLocation SHELL_CONTEXT "${UNINSTALL_REGISTRY_KEY}" InstallLocation
  ${EndIf}
  !ifndef BUILD_UNINSTALLER
    ; Older builds only registered the quoted uninstaller command.
    ${If} $OpenMailLocation == ""
      ReadRegStr $0 SHELL_CONTEXT "${UNINSTALL_REGISTRY_KEY}" UninstallString
      ; installUtil.nsh defines the helper after the wizard pages.
      Push $0
      Call GetInQuotes
      Pop $1
      ${GetParent} "$1" $OpenMailLocation
    ${EndIf}
  !endif
  ${If} $OpenMailLocation != ""
    GetFullPathName $OpenMailLocation "$OpenMailLocation"
    ${IfNot} ${FileExists} "$OpenMailLocation\${APP_EXECUTABLE_FILENAME}"
    ${OrIfNot} ${FileExists} "$OpenMailLocation\${UNINSTALL_FILENAME}"
      StrCpy $OpenMailLocation ""
    ${EndIf}
  ${EndIf}
!macroend

!ifndef BUILD_UNINSTALLER
  Var OpenMailDesktopBox
  Var OpenMailStartBox
  Var OpenMailDesktopChoice
  Var OpenMailStartChoice
  Var OpenMailOptionsMode

  !macro OpenMailLanguage id welcome title subtitle desktop start folder
    LangString OpenMailWelcome ${id} "${welcome}"
    LangString OpenMailOptionsTitle ${id} "${title}"
    LangString OpenMailOptionsSubtitle ${id} "${subtitle}"
    LangString OpenMailDesktopLabel ${id} "${desktop}"
    LangString OpenMailStartLabel ${id} "${start}"
    LangString OpenMailFolderError ${id} "${folder}"
  !macroend

  !macro customInit
    ; Run after electron-builder's single-instance check, including on reinstalls.
    ${If} ${isUpdated}
    ${OrIf} ${Silent}
      ReadRegStr $0 SHELL_CONTEXT "${INSTALL_REGISTRY_KEY}" InstallLanguage
      ${If} $0 != ""
        StrCpy $LANGUAGE $0
      ${EndIf}
      Call OpenMailRestoreLocation
    ${ElseIfNot} ${UAC_IsInnerInstance}
      !insertmacro MUI_LANGDLL_DISPLAY
    ${EndIf}
  !macroend

  !macro customInstallMode
    ${If} ${isUpdated}
      ${If} $installMode == "all"
        StrCpy $isForceMachineInstall 1
      ${Else}
        StrCpy $isForceCurrentInstall 1
      ${EndIf}
    ${EndIf}
  !macroend

  !macro customWelcomePage
    LangString OpenMailUninstallShortcut 1033 "Uninstall OpenMail"
    LangString OpenMailUninstallShortcut 2052 "卸载 OpenMail"
    LangString OpenMailUninstallShortcut 1028 "解除安裝 OpenMail"
    LangString OpenMailUninstallShortcut 1041 "OpenMail のアンインストール"
    LangString OpenMailUninstallShortcut 1042 "OpenMail 제거"
    !insertmacro OpenMailLanguage 1033 "Choose who can use OpenMail, the installation folder and shortcuts.$\r$\n$\r$\nClose OpenMail if it is running.$\r$\n$\r$\nClick Next to continue." "Installation options" "Choose shortcuts and confirm the installation folder." "Create a desktop shortcut" "Create a Start menu shortcut" "Choose an empty folder or the folder where OpenMail is already installed."
    !insertmacro OpenMailLanguage 2052 "接下来请选择安装范围、安装目录和快捷方式。$\r$\n$\r$\n如果 OpenMail 正在运行，请先退出应用。$\r$\n$\r$\n单击“下一步”继续。" "安装选项" "选择要创建的快捷方式，并确认安装目录。" "创建桌面快捷方式" "创建开始菜单快捷方式" "请选择空文件夹或 OpenMail 当前的安装目录。"
    !insertmacro OpenMailLanguage 1028 "接下來請選擇安裝範圍、安裝資料夾和捷徑。$\r$\n$\r$\n如果 OpenMail 正在執行，請先結束應用程式。$\r$\n$\r$\n按一下「下一步」繼續。" "安裝選項" "選擇要建立的捷徑，並確認安裝資料夾。" "建立桌面捷徑" "建立開始功能表捷徑" "請選擇空白資料夾或 OpenMail 目前的安裝資料夾。"
    !insertmacro OpenMailLanguage 1041 "OpenMail を使用するユーザー、インストール先、ショートカットを選択します。$\r$\n$\r$\nOpenMail が起動している場合は終了してください。$\r$\n$\r$\n「次へ」をクリックして続行します。" "インストールオプション" "ショートカットを選択し、インストール先を確認してください。" "デスクトップにショートカットを作成する" "スタートメニューにショートカットを作成する" "空のフォルダーまたは現在の OpenMail のインストール先を選択してください。"
    !insertmacro OpenMailLanguage 1042 "OpenMail을 사용할 사용자, 설치 폴더 및 바로 가기를 선택하세요.$\r$\n$\r$\nOpenMail이 실행 중이면 먼저 종료하세요.$\r$\n$\r$\n계속하려면 ‘다음’을 클릭하세요." "설치 옵션" "바로 가기를 선택하고 설치 폴더를 확인하세요." "바탕 화면에 바로 가기 만들기" "시작 메뉴에 바로 가기 만들기" "빈 폴더 또는 OpenMail이 설치된 폴더를 선택하세요."
    !define MUI_WELCOMEPAGE_TEXT "$(OpenMailWelcome)"
    !define MUI_FINISHPAGE_RUN_NOTCHECKED
    !insertmacro skipPageIfUpdated
    !insertmacro MUI_PAGE_WELCOME

    ; Supply the directory page below so the confirmed path is used verbatim.
    ; The stock page adds a product subfolder after the user clicks Install.
    !undef allowToChangeInstallationDirectory
  !macroend

  !macro customPageAfterChangeDir
    ; Keep electron-builder's shortcut handling for automatic updates.
    !define allowToChangeInstallationDirectory
    !define MUI_PAGE_CUSTOMFUNCTION_PRE OpenMailPrepareDirectory
    !define MUI_PAGE_CUSTOMFUNCTION_LEAVE OpenMailValidateDirectory
    !insertmacro MUI_PAGE_DIRECTORY
    Page custom OpenMailShowOptions OpenMailSaveOptions

    Function OpenMailPrepareDirectory
      ${If} ${isUpdated}
        Abort
      ${EndIf}
      ; The scope page may have reset the folder. Keep edits when going back.
      ${If} $OpenMailOptionsMode != $installMode
        Call OpenMailRestoreLocation
      ${EndIf}
    FunctionEnd

    Function OpenMailRestoreLocation
      !insertmacro OpenMailReadLocation
      ${If} $OpenMailLocation != ""
        !insertmacro GetDParameter $R0
        ${If} $R0 == ""
          StrCpy $INSTDIR $OpenMailLocation
        ${EndIf}
      ${EndIf}
    FunctionEnd

    Function OpenMailValidateDirectory
      ${NSD_GetText} $mui.DirectoryPage.Directory $0
      GetFullPathName $1 "$0"
      ${If} $1 != $OpenMailLocation
        ; The uninstaller removes the entire install folder.
        ${If} ${FileExists} "$1"
          System::Call 'shlwapi::PathIsDirectoryEmptyW(w r1) i.r2'
          ${If} $2 == 0
            MessageBox MB_OK|MB_ICONEXCLAMATION "$(OpenMailFolderError)"
            Abort
          ${EndIf}
        ${EndIf}
      ${EndIf}
    FunctionEnd

    Function OpenMailShowOptions
      ${If} ${isUpdated}
        Abort
      ${EndIf}
      ${If} $OpenMailOptionsMode != $installMode
        StrCpy $OpenMailOptionsMode $installMode
        StrCpy $OpenMailDesktopChoice ${BST_CHECKED}
        StrCpy $OpenMailStartChoice ${BST_CHECKED}
        ${If} $OpenMailLocation != ""
          !insertmacro setLinkVars
          ${IfNot} ${FileExists} "$oldDesktopLink"
            StrCpy $OpenMailDesktopChoice ${BST_UNCHECKED}
          ${EndIf}
          ${IfNot} ${FileExists} "$oldStartMenuLink"
            StrCpy $OpenMailStartChoice ${BST_UNCHECKED}
          ${EndIf}
        ${EndIf}
      ${EndIf}

      !insertmacro MUI_HEADER_TEXT "$(OpenMailOptionsTitle)" "$(OpenMailOptionsSubtitle)"
      nsDialogs::Create 1018
      Pop $0
      ${If} $0 == error
        Quit
      ${EndIf}
      ${NSD_CreateLabel} 0 0 100% 12u "$(MUI_TEXT_DIRECTORY_TITLE)"
      Pop $0
      ${NSD_CreateText} 0 15u 100% 14u "$INSTDIR"
      Pop $0
      SendMessage $0 ${EM_SETREADONLY} 1 0
      ${NSD_CreateCheckbox} 0 49u 100% 14u "$(OpenMailDesktopLabel)"
      Pop $OpenMailDesktopBox
      ${NSD_SetState} $OpenMailDesktopBox $OpenMailDesktopChoice
      ${NSD_CreateCheckbox} 0 69u 100% 14u "$(OpenMailStartLabel)"
      Pop $OpenMailStartBox
      ${NSD_SetState} $OpenMailStartBox $OpenMailStartChoice
      ${NSD_OnBack} OpenMailSaveOptions
      GetDlgItem $0 $HWNDPARENT 1
      SendMessage $0 ${WM_SETTEXT} 0 "STR:$(^InstallBtn)"
      nsDialogs::Show
    FunctionEnd

    Function OpenMailSaveOptions
      ${NSD_GetState} $OpenMailDesktopBox $OpenMailDesktopChoice
      ${NSD_GetState} $OpenMailStartBox $OpenMailStartChoice
    FunctionEnd
  !macroend

  ; Defer the built-in shortcut macros until the choices are known.
  ; The uninstaller still uses the standard shortcut cleanup.
  !macro customHeader
    !define DO_NOT_CREATE_DESKTOP_SHORTCUT
    !define DO_NOT_CREATE_START_MENU_SHORTCUT
  !macroend

  !macro customInstall
    !undef DO_NOT_CREATE_DESKTOP_SHORTCUT
    !undef DO_NOT_CREATE_START_MENU_SHORTCUT
    WriteRegStr SHELL_CONTEXT "${UNINSTALL_REGISTRY_KEY}" InstallLocation "$INSTDIR"
    WriteRegStr SHELL_CONTEXT "${INSTALL_REGISTRY_KEY}" InstallLanguage "$LANGUAGE"
    ${If} $OpenMailStartChoice != ${BST_UNCHECKED}
      !insertmacro addStartMenuLink $keepShortcuts
      ${If} ${FileExists} "$newStartMenuLink"
        StrCpy $launchLink "$newStartMenuLink"
        StrCpy $0 "/currentuser"
        ${If} $installMode == "all"
          StrCpy $0 "/allusers"
        ${EndIf}
        CreateShortCut "$SMPROGRAMS\$(OpenMailUninstallShortcut).lnk" "$INSTDIR\${UNINSTALL_FILENAME}" "$0"
        ${IfNot} ${Errors}
          WriteRegStr SHELL_CONTEXT "${INSTALL_REGISTRY_KEY}" UninstallShortcut "$(OpenMailUninstallShortcut)"
        ${EndIf}
      ${EndIf}
    ${EndIf}
    ${If} $OpenMailDesktopChoice != ${BST_UNCHECKED}
      !insertmacro addDesktopLink $keepShortcuts
    ${EndIf}
  !macroend
!else
  !macro OpenMailUninstallLanguage id confirm error
    LangString OpenMailUninstallConfirm ${id} "${confirm}"
    LangString OpenMailUninstallError ${id} "${error}"
  !macroend

  !macro customUnWelcomePage
    !insertmacro OpenMailUninstallLanguage 1033 "This removes OpenMail and its shortcuts. Your local mail and settings will be kept.$\r$\nCheck the folder below, then click Uninstall to continue." "The registered OpenMail installation could not be verified."
    !insertmacro OpenMailUninstallLanguage 2052 "此操作将移除 OpenMail 程序和快捷方式，保留本地邮件和设置。$\r$\n请核对下方安装目录，然后单击“卸载”。" "无法确认 OpenMail 的安装目录。"
    !insertmacro OpenMailUninstallLanguage 1028 "這將移除 OpenMail 程式及捷徑，並保留本機郵件和設定。$\r$\n請確認下方的安裝資料夾，然後按一下「解除安裝」。" "無法確認 OpenMail 的安裝資料夾。"
    !insertmacro OpenMailUninstallLanguage 1041 "OpenMail とショートカットを削除します。ローカルのメールと設定は保持されます。$\r$\nインストール先を確認して「アンインストール」をクリックしてください。" "OpenMail のインストール先を確認できませんでした。"
    !insertmacro OpenMailUninstallLanguage 1042 "OpenMail과 바로 가기를 제거합니다. 로컬 메일과 설정은 유지됩니다.$\r$\n아래 설치 폴더를 확인한 후 ‘제거’를 클릭하세요." "OpenMail 설치 폴더를 확인할 수 없습니다."
    !insertmacro MUI_UNPAGE_WELCOME
    !define MUI_UNCONFIRMPAGE_TEXT_TOP "$(OpenMailUninstallConfirm)"
    !define MUI_PAGE_CUSTOMFUNCTION_SHOW un.OpenMailConfirmShow
    !insertmacro MUI_UNPAGE_CONFIRM

    Function un.OpenMailConfirmShow
      ; The assisted template places its scope page after the confirmation.
      ; For a single installation that page is skipped.
      ${If} $hasPerUserInstallation == 1
      ${AndIf} $hasPerMachineInstallation == 1
        Return
      ${EndIf}
      GetDlgItem $0 $HWNDPARENT 1
      SendMessage $0 ${WM_SETTEXT} 0 "STR:$(^UninstallBtn)"
    FunctionEnd
  !macroend

  !macro customUnInit
    ReadRegStr $0 SHELL_CONTEXT "${INSTALL_REGISTRY_KEY}" InstallLanguage
    ${If} $0 != ""
      StrCpy $LANGUAGE $0
    ${EndIf}
    !insertmacro OpenMailReadLocation
    ${If} $OpenMailLocation != ""
      StrCpy $INSTDIR $OpenMailLocation
    ${EndIf}
  !macroend

  !macro customUnInstall
    ; Never recursively remove a guessed or unrelated folder.
    !insertmacro OpenMailReadLocation
    ${If} $OpenMailLocation == ""
    ${OrIf} $OpenMailLocation != $INSTDIR
      MessageBox MB_OK|MB_ICONSTOP "$(OpenMailUninstallError)" /SD IDOK
      SetErrorLevel 2
      Quit
    ${EndIf}
    ReadRegStr $0 SHELL_CONTEXT "${INSTALL_REGISTRY_KEY}" UninstallShortcut
    ${If} $0 != ""
      Delete "$SMPROGRAMS\$0.lnk"
    ${EndIf}
  !macroend
!endif
