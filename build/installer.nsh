; The launcher was called Savepoint before. Once the new one is in place, the old one is removed.
; Its settings, saves and sign-ins stay: the launcher takes them over at its first start.
!define SAVEPOINT "57f16089-5643-5dca-ad43-c487ef5f7b7b"
!macro customInstall
  ReadRegStr $R0 SHELL_CONTEXT "Software\Microsoft\Windows\CurrentVersion\Uninstall\${SAVEPOINT}" "UninstallString"
  ReadRegStr $R1 SHELL_CONTEXT "Software\${SAVEPOINT}" "InstallLocation"
  ${If} $R0 != ""
  ${AndIf} $R1 != ""
  ${AndIf} $R1 != $INSTDIR
  ${AndIf} ${FileExists} "$R1\Uninstall Savepoint.exe"
    ; Ask it to close, which lets it finish what it is doing. If it only hides next to the clock, end it.
    nsExec::Exec '"$SYSDIR\taskkill.exe" /IM Savepoint.exe'
    Pop $R2
    ${If} $R2 == 0
      DetailPrint "Closing Savepoint"
      Sleep 4000
      nsExec::Exec '"$SYSDIR\taskkill.exe" /F /T /IM Savepoint.exe'
      Pop $R2
      Sleep 1000
    ${EndIf}
    ClearErrors
    ExecWait '$R0 /S _?=$R1' $R2
    ; Only when it is really gone. Otherwise Windows' list of apps can still remove it.
    ${IfNot} ${FileExists} "$R1\Savepoint.exe"
      Delete "$R1\Uninstall Savepoint.exe"
      RMDir "$R1"
      DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "app.savepoint.launcher"
      DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "electron.app.Savepoint"
    ${EndIf}
  ${EndIf}
!macroend

; The small service for GOG games goes too. It stands in a folder of the administrators, so Windows asks. An update leaves it alone.
!macro customUnInstall
  ${ifNot} ${isUpdated}
    ${if} ${FileExists} "$PROGRAMFILES64\Reborn Game Launcher Service\rgl-galaxy.exe"
      ExecShellWait "runas" "$PROGRAMFILES64\Reborn Game Launcher Service\rgl-galaxy.exe" "remove" SW_HIDE
    ${endIf}
  ${endIf}
!macroend
