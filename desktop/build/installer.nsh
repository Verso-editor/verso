; Added to the Windows installer by electron-builder (build/installer.nsh is found by its name).
; Removing Verso also takes it off the start-up list (desktop/autostart.js, NAME); an update, which runs this too, does not.
!macro customUnInstall
  ${ifNot} ${isUpdated}
    DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "Verso"
    DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run" "Verso"
  ${endIf}
!macroend
