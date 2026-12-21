[Setup]
AppId={{7D9E4A21-8C44-4B79-9E55-4E6B1E02A8B4}
AppName=Open Workspace
#ifndef AppVersion
#define AppVersion "0.1.0"
#endif
AppVersion={#AppVersion}
AppPublisher=Empty Pockets / OpenWorkspace
AppPublisherURL=https://github.com/Literally-davca/open-workspace
; Per-user install by default (no UAC prompt): the in-app self-update
; replaces the exe in place, which needs a user-writable directory.
; An existing installation (e.g. an older admin install in Program
; Files) is still respected: UsePreviousAppDir/UsePreviousPrivileges
; reuse its directory and install mode instead of creating a second
; per-user copy next to it.
DefaultDirName={localappdata}\Programs\OpenWorkspace Desktop
DefaultGroupName=Open Workspace
PrivilegesRequired=lowest
PrivilegesRequiredOverridesAllowed=dialog
UsePreviousAppDir=yes
UsePreviousPrivileges=yes
SetupIconFile=..\assets\icon.ico
UninstallDisplayIcon={app}\icon.ico
VersionInfoProductName=Open Workspace
VersionInfoCompany=Empty Pockets
VersionInfoDescription=Open Workspace Desktop Setup
OutputDir=dist
OutputBaseFilename=OpenWorkspaceDesktop-Setup-x86_64
Compression=lzma2
SolidCompression=yes
WizardStyle=modern
; File associations (the whole .open* set + legacy .epdoc/
; .epsheet/.epslides) are registered below; tell Explorer to refresh.
ChangesAssociations=yes

[Languages]
Name: "english"; MessagesFile: "compiler:Default.isl"
Name: "czech"; MessagesFile: "compiler:Languages\Czech.isl"

[Types]
Name: "compact"; Description: "Core only (doporučeno pro menší týmy)"
Name: "full"; Description: "Všechny nativní komponenty (včetně Skladu a zkratek)"
Name: "custom"; Description: "Vlastní výběr komponent"; Flags: iscustom

[Components]
Name: "core"; Description: "Core (WebDAV/Mirror sync, notifikace, .open* asociace vč. .openmind)"; Types: compact full custom; Flags: fixed
Name: "warehouse"; Description: "OpenWarehouse Hardware Bridge (USB/HID čtečka čárových kódů + tisk štítků ZPL / systémový)"; Types: full
Name: "launcher"; Description: "Globální klávesová zkratka (Ctrl+Shift+Space mini-launcher)"; Types: full
Name: "explorer"; Description: "Kontextové menu v Průzkumníku Windows (Otevřít ve webu / Sdílet odkaz)"; Types: full

[Tasks]
Name: "desktopicon"; Description: "{cm:CreateDesktopIcon}"; GroupDescription: "{cm:AdditionalIcons}"; Flags: unchecked
Name: "autostart"; Description: "Start Open Workspace automatically when Windows starts"; GroupDescription: "Startup:"

[Files]
Source: "..\target\release\open-workspace-desktop.exe"; DestDir: "{app}"; Flags: ignoreversion
Source: "..\assets\icon.ico"; DestDir: "{app}"; Flags: ignoreversion
; Per-file-type icons (one .ico per registered extension, generated
; from assets\filetypes\*.svg by assets\generate_filetype_icons.py).
Source: "..\assets\filetypes\opendocs.ico"; DestDir: "{app}\icons"; Flags: ignoreversion
Source: "..\assets\filetypes\opensheets.ico"; DestDir: "{app}\icons"; Flags: ignoreversion
Source: "..\assets\filetypes\openslides.ico"; DestDir: "{app}\icons"; Flags: ignoreversion
Source: "..\assets\filetypes\openforms.ico"; DestDir: "{app}\icons"; Flags: ignoreversion
Source: "..\assets\filetypes\openkeep.ico"; DestDir: "{app}\icons"; Flags: ignoreversion
Source: "..\assets\filetypes\opentasks.ico"; DestDir: "{app}\icons"; Flags: ignoreversion
Source: "..\assets\filetypes\openchat.ico"; DestDir: "{app}\icons"; Flags: ignoreversion
Source: "..\assets\filetypes\openautomate.ico"; DestDir: "{app}\icons"; Flags: ignoreversion
Source: "..\assets\filetypes\openmind.ico"; DestDir: "{app}\icons"; Flags: ignoreversion
Source: "..\assets\filetypes\epdoc.ico"; DestDir: "{app}\icons"; Flags: ignoreversion
Source: "..\assets\filetypes\epsheet.ico"; DestDir: "{app}\icons"; Flags: ignoreversion
Source: "..\assets\filetypes\epslides.ico"; DestDir: "{app}\icons"; Flags: ignoreversion

[Icons]
Name: "{group}\Open Workspace"; Filename: "{app}\open-workspace-desktop.exe"; IconFilename: "{app}\icon.ico"
Name: "{group}\Uninstall Open Workspace"; Filename: "{uninstallexe}"; IconFilename: "{app}\icon.ico"
Name: "{autodesktop}\Open Workspace"; Filename: "{app}\open-workspace-desktop.exe"; IconFilename: "{app}\icon.ico"; Tasks: desktopicon

[Registry]
Root: HKCU; Subkey: "Software\Microsoft\Windows\CurrentVersion\Run"; ValueType: string; ValueName: "OpenWorkspaceDesktop"; ValueData: """{app}\open-workspace-desktop.exe"""; Flags: uninsdeletevalue; Tasks: autostart
; --- Native file associations (whole .open* set + legacy names) ---
; Per-user (HKCU), matching the per-user install; the app also
; self-registers the same keys on startup (portable/self-update,
; other users after an admin install) — see src/filetypes.rs
; registry_plan, which this section mirrors. Each extension has its
; own ProgId and DefaultIcon. ProgId/Capabilities keys are removed
; on uninstall (uninsdeletekey); extension defaults are removed by
; the [Code] section only when they still point at our ProgId, so a
; default the user changed later is never deleted.

; .opendocs
Root: HKCU; Subkey: "Software\Classes\OpenWorkspace.OpenDocs"; ValueType: string; ValueData: "Dokument OpenDocs"; Flags: uninsdeletekey
Root: HKCU; Subkey: "Software\Classes\OpenWorkspace.OpenDocs\DefaultIcon"; ValueType: string; ValueData: """{app}\icons\opendocs.ico"",0"
Root: HKCU; Subkey: "Software\Classes\OpenWorkspace.OpenDocs\shell\open"; ValueType: string; ValueData: "Otevřít v Open Workspace"
Root: HKCU; Subkey: "Software\Classes\OpenWorkspace.OpenDocs\shell\open\command"; ValueType: string; ValueData: """{app}\open-workspace-desktop.exe"" ""%1"""
Root: HKCU; Subkey: "Software\Classes\.opendocs"; ValueType: string; ValueData: "OpenWorkspace.OpenDocs"
Root: HKCU; Subkey: "Software\Classes\.opendocs"; ValueType: string; ValueName: "Content Type"; ValueData: "application/vnd.open-workspace.docs+html"; Flags: uninsdeletevalue
Root: HKCU; Subkey: "Software\Classes\.opendocs"; ValueType: string; ValueName: "PerceivedType"; ValueData: "document"; Flags: uninsdeletevalue
Root: HKCU; Subkey: "Software\Classes\.opendocs\OpenWithProgids"; ValueType: string; ValueName: "OpenWorkspace.OpenDocs"; ValueData: ""; Flags: uninsdeletevalue
Root: HKCU; Subkey: "Software\OpenWorkspace\Desktop\Capabilities\FileAssociations"; ValueType: string; ValueName: ".opendocs"; ValueData: "OpenWorkspace.OpenDocs"; Flags: uninsdeletevalue
Root: HKCU; Subkey: "Software\Classes\Applications\open-workspace-desktop.exe\SupportedTypes"; ValueType: string; ValueName: ".opendocs"; ValueData: ""; Flags: uninsdeletevalue

; Custom URL protocol: openworkspace://connect?...
Root: HKCU; Subkey: "Software\Classes\openworkspace"; ValueType: string; ValueData: "URL:Open Workspace Protocol"; Flags: uninsdeletekey
Root: HKCU; Subkey: "Software\Classes\openworkspace"; ValueType: string; ValueName: "URL Protocol"; ValueData: ""
Root: HKCU; Subkey: "Software\Classes\openworkspace\DefaultIcon"; ValueType: string; ValueData: """{app}\open-workspace-desktop.exe"",0"
Root: HKCU; Subkey: "Software\Classes\openworkspace\shell\open\command"; ValueType: string; ValueData: """{app}\open-workspace-desktop.exe"" ""%1"""
Root: HKCU; Subkey: "Software\Classes\OpenWorkspace.Url"; ValueType: string; ValueData: "URL:Open Workspace Protocol"; Flags: uninsdeletekey
Root: HKCU; Subkey: "Software\Classes\OpenWorkspace.Url"; ValueType: string; ValueName: "URL Protocol"; ValueData: ""
Root: HKCU; Subkey: "Software\Classes\OpenWorkspace.Url\DefaultIcon"; ValueType: string; ValueData: """{app}\open-workspace-desktop.exe"",0"
Root: HKCU; Subkey: "Software\Classes\OpenWorkspace.Url\shell\open\command"; ValueType: string; ValueData: """{app}\open-workspace-desktop.exe"" ""%1"""
Root: HKCU; Subkey: "Software\OpenWorkspace\Desktop\Capabilities\URLAssociations"; ValueType: string; ValueName: "openworkspace"; ValueData: "OpenWorkspace.Url"; Flags: uninsdeletevalue

; .opensheets
Root: HKCU; Subkey: "Software\Classes\OpenWorkspace.OpenSheets"; ValueType: string; ValueData: "Tabulka OpenSheets"; Flags: uninsdeletekey
Root: HKCU; Subkey: "Software\Classes\OpenWorkspace.OpenSheets\DefaultIcon"; ValueType: string; ValueData: """{app}\icons\opensheets.ico"",0"
Root: HKCU; Subkey: "Software\Classes\OpenWorkspace.OpenSheets\shell\open"; ValueType: string; ValueData: "Otevřít v Open Workspace"
Root: HKCU; Subkey: "Software\Classes\OpenWorkspace.OpenSheets\shell\open\command"; ValueType: string; ValueData: """{app}\open-workspace-desktop.exe"" ""%1"""
Root: HKCU; Subkey: "Software\Classes\.opensheets"; ValueType: string; ValueData: "OpenWorkspace.OpenSheets"
Root: HKCU; Subkey: "Software\Classes\.opensheets"; ValueType: string; ValueName: "Content Type"; ValueData: "application/vnd.open-workspace.sheets+json"; Flags: uninsdeletevalue
Root: HKCU; Subkey: "Software\Classes\.opensheets"; ValueType: string; ValueName: "PerceivedType"; ValueData: "document"; Flags: uninsdeletevalue
Root: HKCU; Subkey: "Software\Classes\.opensheets\OpenWithProgids"; ValueType: string; ValueName: "OpenWorkspace.OpenSheets"; ValueData: ""; Flags: uninsdeletevalue
Root: HKCU; Subkey: "Software\OpenWorkspace\Desktop\Capabilities\FileAssociations"; ValueType: string; ValueName: ".opensheets"; ValueData: "OpenWorkspace.OpenSheets"; Flags: uninsdeletevalue
Root: HKCU; Subkey: "Software\Classes\Applications\open-workspace-desktop.exe\SupportedTypes"; ValueType: string; ValueName: ".opensheets"; ValueData: ""; Flags: uninsdeletevalue

; .openslides
Root: HKCU; Subkey: "Software\Classes\OpenWorkspace.OpenSlides"; ValueType: string; ValueData: "Prezentace OpenSlides"; Flags: uninsdeletekey
Root: HKCU; Subkey: "Software\Classes\OpenWorkspace.OpenSlides\DefaultIcon"; ValueType: string; ValueData: """{app}\icons\openslides.ico"",0"
Root: HKCU; Subkey: "Software\Classes\OpenWorkspace.OpenSlides\shell\open"; ValueType: string; ValueData: "Otevřít v Open Workspace"
Root: HKCU; Subkey: "Software\Classes\OpenWorkspace.OpenSlides\shell\open\command"; ValueType: string; ValueData: """{app}\open-workspace-desktop.exe"" ""%1"""
Root: HKCU; Subkey: "Software\Classes\.openslides"; ValueType: string; ValueData: "OpenWorkspace.OpenSlides"
Root: HKCU; Subkey: "Software\Classes\.openslides"; ValueType: string; ValueName: "Content Type"; ValueData: "application/vnd.open-workspace.slides+zip"; Flags: uninsdeletevalue
Root: HKCU; Subkey: "Software\Classes\.openslides"; ValueType: string; ValueName: "PerceivedType"; ValueData: "document"; Flags: uninsdeletevalue
Root: HKCU; Subkey: "Software\Classes\.openslides\OpenWithProgids"; ValueType: string; ValueName: "OpenWorkspace.OpenSlides"; ValueData: ""; Flags: uninsdeletevalue
Root: HKCU; Subkey: "Software\OpenWorkspace\Desktop\Capabilities\FileAssociations"; ValueType: string; ValueName: ".openslides"; ValueData: "OpenWorkspace.OpenSlides"; Flags: uninsdeletevalue
Root: HKCU; Subkey: "Software\Classes\Applications\open-workspace-desktop.exe\SupportedTypes"; ValueType: string; ValueName: ".openslides"; ValueData: ""; Flags: uninsdeletevalue

; .openforms
Root: HKCU; Subkey: "Software\Classes\OpenWorkspace.OpenForms"; ValueType: string; ValueData: "Formulář OpenForms"; Flags: uninsdeletekey
Root: HKCU; Subkey: "Software\Classes\OpenWorkspace.OpenForms\DefaultIcon"; ValueType: string; ValueData: """{app}\icons\openforms.ico"",0"
Root: HKCU; Subkey: "Software\Classes\OpenWorkspace.OpenForms\shell\open"; ValueType: string; ValueData: "Otevřít v Open Workspace"
Root: HKCU; Subkey: "Software\Classes\OpenWorkspace.OpenForms\shell\open\command"; ValueType: string; ValueData: """{app}\open-workspace-desktop.exe"" ""%1"""
Root: HKCU; Subkey: "Software\Classes\.openforms"; ValueType: string; ValueData: "OpenWorkspace.OpenForms"
Root: HKCU; Subkey: "Software\Classes\.openforms"; ValueType: string; ValueName: "Content Type"; ValueData: "application/vnd.open-workspace.forms+json"; Flags: uninsdeletevalue
Root: HKCU; Subkey: "Software\Classes\.openforms"; ValueType: string; ValueName: "PerceivedType"; ValueData: "document"; Flags: uninsdeletevalue
Root: HKCU; Subkey: "Software\Classes\.openforms\OpenWithProgids"; ValueType: string; ValueName: "OpenWorkspace.OpenForms"; ValueData: ""; Flags: uninsdeletevalue
Root: HKCU; Subkey: "Software\OpenWorkspace\Desktop\Capabilities\FileAssociations"; ValueType: string; ValueName: ".openforms"; ValueData: "OpenWorkspace.OpenForms"; Flags: uninsdeletevalue
Root: HKCU; Subkey: "Software\Classes\Applications\open-workspace-desktop.exe\SupportedTypes"; ValueType: string; ValueName: ".openforms"; ValueData: ""; Flags: uninsdeletevalue

; .openkeep
Root: HKCU; Subkey: "Software\Classes\OpenWorkspace.OpenKeep"; ValueType: string; ValueData: "Poznámka OpenKeep"; Flags: uninsdeletekey
Root: HKCU; Subkey: "Software\Classes\OpenWorkspace.OpenKeep\DefaultIcon"; ValueType: string; ValueData: """{app}\icons\openkeep.ico"",0"
Root: HKCU; Subkey: "Software\Classes\OpenWorkspace.OpenKeep\shell\open"; ValueType: string; ValueData: "Otevřít v Open Workspace"
Root: HKCU; Subkey: "Software\Classes\OpenWorkspace.OpenKeep\shell\open\command"; ValueType: string; ValueData: """{app}\open-workspace-desktop.exe"" ""%1"""
Root: HKCU; Subkey: "Software\Classes\.openkeep"; ValueType: string; ValueData: "OpenWorkspace.OpenKeep"
Root: HKCU; Subkey: "Software\Classes\.openkeep"; ValueType: string; ValueName: "Content Type"; ValueData: "application/vnd.open-workspace.keep+json"; Flags: uninsdeletevalue
Root: HKCU; Subkey: "Software\Classes\.openkeep"; ValueType: string; ValueName: "PerceivedType"; ValueData: "document"; Flags: uninsdeletevalue
Root: HKCU; Subkey: "Software\Classes\.openkeep\OpenWithProgids"; ValueType: string; ValueName: "OpenWorkspace.OpenKeep"; ValueData: ""; Flags: uninsdeletevalue
Root: HKCU; Subkey: "Software\OpenWorkspace\Desktop\Capabilities\FileAssociations"; ValueType: string; ValueName: ".openkeep"; ValueData: "OpenWorkspace.OpenKeep"; Flags: uninsdeletevalue
Root: HKCU; Subkey: "Software\Classes\Applications\open-workspace-desktop.exe\SupportedTypes"; ValueType: string; ValueName: ".openkeep"; ValueData: ""; Flags: uninsdeletevalue

; .opentasks
Root: HKCU; Subkey: "Software\Classes\OpenWorkspace.OpenTasks"; ValueType: string; ValueData: "Úkoly OpenTasks"; Flags: uninsdeletekey
Root: HKCU; Subkey: "Software\Classes\OpenWorkspace.OpenTasks\DefaultIcon"; ValueType: string; ValueData: """{app}\icons\opentasks.ico"",0"
Root: HKCU; Subkey: "Software\Classes\OpenWorkspace.OpenTasks\shell\open"; ValueType: string; ValueData: "Otevřít v Open Workspace"
Root: HKCU; Subkey: "Software\Classes\OpenWorkspace.OpenTasks\shell\open\command"; ValueType: string; ValueData: """{app}\open-workspace-desktop.exe"" ""%1"""
Root: HKCU; Subkey: "Software\Classes\.opentasks"; ValueType: string; ValueData: "OpenWorkspace.OpenTasks"
Root: HKCU; Subkey: "Software\Classes\.opentasks"; ValueType: string; ValueName: "Content Type"; ValueData: "application/vnd.open-workspace.tasks+json"; Flags: uninsdeletevalue
Root: HKCU; Subkey: "Software\Classes\.opentasks"; ValueType: string; ValueName: "PerceivedType"; ValueData: "document"; Flags: uninsdeletevalue
Root: HKCU; Subkey: "Software\Classes\.opentasks\OpenWithProgids"; ValueType: string; ValueName: "OpenWorkspace.OpenTasks"; ValueData: ""; Flags: uninsdeletevalue
Root: HKCU; Subkey: "Software\OpenWorkspace\Desktop\Capabilities\FileAssociations"; ValueType: string; ValueName: ".opentasks"; ValueData: "OpenWorkspace.OpenTasks"; Flags: uninsdeletevalue
Root: HKCU; Subkey: "Software\Classes\Applications\open-workspace-desktop.exe\SupportedTypes"; ValueType: string; ValueName: ".opentasks"; ValueData: ""; Flags: uninsdeletevalue

; .openchat
Root: HKCU; Subkey: "Software\Classes\OpenWorkspace.OpenChat"; ValueType: string; ValueData: "Chat OpenChat"; Flags: uninsdeletekey
Root: HKCU; Subkey: "Software\Classes\OpenWorkspace.OpenChat\DefaultIcon"; ValueType: string; ValueData: """{app}\icons\openchat.ico"",0"
Root: HKCU; Subkey: "Software\Classes\OpenWorkspace.OpenChat\shell\open"; ValueType: string; ValueData: "Otevřít v Open Workspace"
Root: HKCU; Subkey: "Software\Classes\OpenWorkspace.OpenChat\shell\open\command"; ValueType: string; ValueData: """{app}\open-workspace-desktop.exe"" ""%1"""
Root: HKCU; Subkey: "Software\Classes\.openchat"; ValueType: string; ValueData: "OpenWorkspace.OpenChat"
Root: HKCU; Subkey: "Software\Classes\.openchat"; ValueType: string; ValueName: "Content Type"; ValueData: "application/vnd.open-workspace.chat+json"; Flags: uninsdeletevalue
Root: HKCU; Subkey: "Software\Classes\.openchat"; ValueType: string; ValueName: "PerceivedType"; ValueData: "document"; Flags: uninsdeletevalue
Root: HKCU; Subkey: "Software\Classes\.openchat\OpenWithProgids"; ValueType: string; ValueName: "OpenWorkspace.OpenChat"; ValueData: ""; Flags: uninsdeletevalue
Root: HKCU; Subkey: "Software\OpenWorkspace\Desktop\Capabilities\FileAssociations"; ValueType: string; ValueName: ".openchat"; ValueData: "OpenWorkspace.OpenChat"; Flags: uninsdeletevalue
Root: HKCU; Subkey: "Software\Classes\Applications\open-workspace-desktop.exe\SupportedTypes"; ValueType: string; ValueName: ".openchat"; ValueData: ""; Flags: uninsdeletevalue

; .openautomate
Root: HKCU; Subkey: "Software\Classes\OpenWorkspace.OpenAutomate"; ValueType: string; ValueData: "Automatizace OpenAutomate"; Flags: uninsdeletekey
Root: HKCU; Subkey: "Software\Classes\OpenWorkspace.OpenAutomate\DefaultIcon"; ValueType: string; ValueData: """{app}\icons\openautomate.ico"",0"
Root: HKCU; Subkey: "Software\Classes\OpenWorkspace.OpenAutomate\shell\open"; ValueType: string; ValueData: "Otevřít v Open Workspace"
Root: HKCU; Subkey: "Software\Classes\OpenWorkspace.OpenAutomate\shell\open\command"; ValueType: string; ValueData: """{app}\open-workspace-desktop.exe"" ""%1"""
Root: HKCU; Subkey: "Software\Classes\.openautomate"; ValueType: string; ValueData: "OpenWorkspace.OpenAutomate"
Root: HKCU; Subkey: "Software\Classes\.openautomate"; ValueType: string; ValueName: "Content Type"; ValueData: "application/vnd.open-workspace.automate+json"; Flags: uninsdeletevalue
Root: HKCU; Subkey: "Software\Classes\.openautomate"; ValueType: string; ValueName: "PerceivedType"; ValueData: "document"; Flags: uninsdeletevalue
Root: HKCU; Subkey: "Software\Classes\.openautomate\OpenWithProgids"; ValueType: string; ValueName: "OpenWorkspace.OpenAutomate"; ValueData: ""; Flags: uninsdeletevalue
Root: HKCU; Subkey: "Software\OpenWorkspace\Desktop\Capabilities\FileAssociations"; ValueType: string; ValueName: ".openautomate"; ValueData: "OpenWorkspace.OpenAutomate"; Flags: uninsdeletevalue
Root: HKCU; Subkey: "Software\Classes\Applications\open-workspace-desktop.exe\SupportedTypes"; ValueType: string; ValueName: ".openautomate"; ValueData: ""; Flags: uninsdeletevalue

; .openmind
Root: HKCU; Subkey: "Software\Classes\OpenWorkspace.OpenMind"; ValueType: string; ValueData: "Myšlenková mapa OpenMind"; Flags: uninsdeletekey
Root: HKCU; Subkey: "Software\Classes\OpenWorkspace.OpenMind\DefaultIcon"; ValueType: string; ValueData: """{app}\icons\openmind.ico"",0"
Root: HKCU; Subkey: "Software\Classes\OpenWorkspace.OpenMind\shell\open"; ValueType: string; ValueData: "Otevřít v Open Workspace"
Root: HKCU; Subkey: "Software\Classes\OpenWorkspace.OpenMind\shell\open\command"; ValueType: string; ValueData: """{app}\open-workspace-desktop.exe"" ""%1"""
Root: HKCU; Subkey: "Software\Classes\.openmind"; ValueType: string; ValueData: "OpenWorkspace.OpenMind"
Root: HKCU; Subkey: "Software\Classes\.openmind"; ValueType: string; ValueName: "Content Type"; ValueData: "application/vnd.open-workspace.mind+json"; Flags: uninsdeletevalue
Root: HKCU; Subkey: "Software\Classes\.openmind"; ValueType: string; ValueName: "PerceivedType"; ValueData: "document"; Flags: uninsdeletevalue
Root: HKCU; Subkey: "Software\Classes\.openmind\OpenWithProgids"; ValueType: string; ValueName: "OpenWorkspace.OpenMind"; ValueData: ""; Flags: uninsdeletevalue
Root: HKCU; Subkey: "Software\OpenWorkspace\Desktop\Capabilities\FileAssociations"; ValueType: string; ValueName: ".openmind"; ValueData: "OpenWorkspace.OpenMind"; Flags: uninsdeletevalue
Root: HKCU; Subkey: "Software\Classes\Applications\open-workspace-desktop.exe\SupportedTypes"; ValueType: string; ValueName: ".openmind"; ValueData: ""; Flags: uninsdeletevalue

; Optional Explorer context menu (opt-in component)
Root: HKCU; Subkey: "Software\Classes\*\shell\OpenWorkspace.OpenInWeb"; ValueType: string; ValueData: "Otevřít v Open Workspace (web)"; Flags: uninsdeletekey; Components: explorer
Root: HKCU; Subkey: "Software\Classes\*\shell\OpenWorkspace.OpenInWeb"; ValueType: string; ValueName: "Icon"; ValueData: """{app}\icon.ico"",0"; Components: explorer
Root: HKCU; Subkey: "Software\Classes\*\shell\OpenWorkspace.OpenInWeb\command"; ValueType: string; ValueData: """{app}\open-workspace-desktop.exe"" ""--open-web"" ""%1"""; Components: explorer
Root: HKCU; Subkey: "Software\Classes\*\shell\OpenWorkspace.CopyLink"; ValueType: string; ValueData: "Kopírovat odkaz Open Workspace"; Flags: uninsdeletekey; Components: explorer
Root: HKCU; Subkey: "Software\Classes\*\shell\OpenWorkspace.CopyLink"; ValueType: string; ValueName: "Icon"; ValueData: """{app}\icon.ico"",0"; Components: explorer
Root: HKCU; Subkey: "Software\Classes\*\shell\OpenWorkspace.CopyLink\command"; ValueType: string; ValueData: """{app}\open-workspace-desktop.exe"" ""--copy-link"" ""%1"""; Components: explorer

; Record opt-in component selections in HKCU so the app seeds config.json on first boot
Root: HKCU; Subkey: "Software\OpenWorkspace\Desktop\Components"; ValueType: dword; ValueName: "warehouse_bridge"; ValueData: "1"; Flags: uninsdeletevalue; Components: warehouse
Root: HKCU; Subkey: "Software\OpenWorkspace\Desktop\Components"; ValueType: dword; ValueName: "quick_launcher"; ValueData: "1"; Flags: uninsdeletevalue; Components: launcher
Root: HKCU; Subkey: "Software\OpenWorkspace\Desktop\Components"; ValueType: dword; ValueName: "explorer_menu"; ValueData: "1"; Flags: uninsdeletevalue; Components: explorer

; .epdoc
Root: HKCU; Subkey: "Software\Classes\OpenWorkspace.EpDoc"; ValueType: string; ValueData: "Dokument OpenDocs (starší formát .epdoc)"; Flags: uninsdeletekey
Root: HKCU; Subkey: "Software\Classes\OpenWorkspace.EpDoc\DefaultIcon"; ValueType: string; ValueData: """{app}\icons\epdoc.ico"",0"
Root: HKCU; Subkey: "Software\Classes\OpenWorkspace.EpDoc\shell\open"; ValueType: string; ValueData: "Otevřít v Open Workspace"
Root: HKCU; Subkey: "Software\Classes\OpenWorkspace.EpDoc\shell\open\command"; ValueType: string; ValueData: """{app}\open-workspace-desktop.exe"" ""%1"""
Root: HKCU; Subkey: "Software\Classes\.epdoc"; ValueType: string; ValueData: "OpenWorkspace.EpDoc"
Root: HKCU; Subkey: "Software\Classes\.epdoc"; ValueType: string; ValueName: "Content Type"; ValueData: "application/vnd.ep-workspace.doc+html"; Flags: uninsdeletevalue
Root: HKCU; Subkey: "Software\Classes\.epdoc"; ValueType: string; ValueName: "PerceivedType"; ValueData: "document"; Flags: uninsdeletevalue
Root: HKCU; Subkey: "Software\Classes\.epdoc\OpenWithProgids"; ValueType: string; ValueName: "OpenWorkspace.EpDoc"; ValueData: ""; Flags: uninsdeletevalue
Root: HKCU; Subkey: "Software\OpenWorkspace\Desktop\Capabilities\FileAssociations"; ValueType: string; ValueName: ".epdoc"; ValueData: "OpenWorkspace.EpDoc"; Flags: uninsdeletevalue
Root: HKCU; Subkey: "Software\Classes\Applications\open-workspace-desktop.exe\SupportedTypes"; ValueType: string; ValueName: ".epdoc"; ValueData: ""; Flags: uninsdeletevalue

; .epsheet
Root: HKCU; Subkey: "Software\Classes\OpenWorkspace.EpSheet"; ValueType: string; ValueData: "Tabulka OpenSheets (starší formát .epsheet)"; Flags: uninsdeletekey
Root: HKCU; Subkey: "Software\Classes\OpenWorkspace.EpSheet\DefaultIcon"; ValueType: string; ValueData: """{app}\icons\epsheet.ico"",0"
Root: HKCU; Subkey: "Software\Classes\OpenWorkspace.EpSheet\shell\open"; ValueType: string; ValueData: "Otevřít v Open Workspace"
Root: HKCU; Subkey: "Software\Classes\OpenWorkspace.EpSheet\shell\open\command"; ValueType: string; ValueData: """{app}\open-workspace-desktop.exe"" ""%1"""
Root: HKCU; Subkey: "Software\Classes\.epsheet"; ValueType: string; ValueData: "OpenWorkspace.EpSheet"
Root: HKCU; Subkey: "Software\Classes\.epsheet"; ValueType: string; ValueName: "Content Type"; ValueData: "application/vnd.ep-workspace.sheet+json"; Flags: uninsdeletevalue
Root: HKCU; Subkey: "Software\Classes\.epsheet"; ValueType: string; ValueName: "PerceivedType"; ValueData: "document"; Flags: uninsdeletevalue
Root: HKCU; Subkey: "Software\Classes\.epsheet\OpenWithProgids"; ValueType: string; ValueName: "OpenWorkspace.EpSheet"; ValueData: ""; Flags: uninsdeletevalue
Root: HKCU; Subkey: "Software\OpenWorkspace\Desktop\Capabilities\FileAssociations"; ValueType: string; ValueName: ".epsheet"; ValueData: "OpenWorkspace.EpSheet"; Flags: uninsdeletevalue
Root: HKCU; Subkey: "Software\Classes\Applications\open-workspace-desktop.exe\SupportedTypes"; ValueType: string; ValueName: ".epsheet"; ValueData: ""; Flags: uninsdeletevalue

; .epslides
Root: HKCU; Subkey: "Software\Classes\OpenWorkspace.EpSlides"; ValueType: string; ValueData: "Prezentace OpenSlides (starší formát .epslides)"; Flags: uninsdeletekey
Root: HKCU; Subkey: "Software\Classes\OpenWorkspace.EpSlides\DefaultIcon"; ValueType: string; ValueData: """{app}\icons\epslides.ico"",0"
Root: HKCU; Subkey: "Software\Classes\OpenWorkspace.EpSlides\shell\open"; ValueType: string; ValueData: "Otevřít v Open Workspace"
Root: HKCU; Subkey: "Software\Classes\OpenWorkspace.EpSlides\shell\open\command"; ValueType: string; ValueData: """{app}\open-workspace-desktop.exe"" ""%1"""
Root: HKCU; Subkey: "Software\Classes\.epslides"; ValueType: string; ValueData: "OpenWorkspace.EpSlides"
Root: HKCU; Subkey: "Software\Classes\.epslides"; ValueType: string; ValueName: "Content Type"; ValueData: "application/vnd.openxmlformats-officedocument.presentationml.presentation"; Flags: uninsdeletevalue
Root: HKCU; Subkey: "Software\Classes\.epslides"; ValueType: string; ValueName: "PerceivedType"; ValueData: "document"; Flags: uninsdeletevalue
Root: HKCU; Subkey: "Software\Classes\.epslides\OpenWithProgids"; ValueType: string; ValueName: "OpenWorkspace.EpSlides"; ValueData: ""; Flags: uninsdeletevalue
Root: HKCU; Subkey: "Software\OpenWorkspace\Desktop\Capabilities\FileAssociations"; ValueType: string; ValueName: ".epslides"; ValueData: "OpenWorkspace.EpSlides"; Flags: uninsdeletevalue
Root: HKCU; Subkey: "Software\Classes\Applications\open-workspace-desktop.exe\SupportedTypes"; ValueType: string; ValueName: ".epslides"; ValueData: ""; Flags: uninsdeletevalue

; Default Apps (Capabilities) + "Open with" application entry.
Root: HKCU; Subkey: "Software\OpenWorkspace\Desktop\Capabilities"; ValueType: string; ValueName: "ApplicationName"; ValueData: "Open Workspace"; Flags: uninsdeletekey
Root: HKCU; Subkey: "Software\OpenWorkspace\Desktop\Capabilities"; ValueType: string; ValueName: "ApplicationDescription"; ValueData: "Dokumenty, tabulky a prezentace Open Workspace"
Root: HKCU; Subkey: "Software\RegisteredApplications"; ValueType: string; ValueName: "Open Workspace"; ValueData: "Software\OpenWorkspace\Desktop\Capabilities"; Flags: uninsdeletevalue
Root: HKCU; Subkey: "Software\Classes\Applications\open-workspace-desktop.exe"; ValueType: string; ValueName: "FriendlyAppName"; ValueData: "Open Workspace"; Flags: uninsdeletekey
Root: HKCU; Subkey: "Software\Classes\Applications\open-workspace-desktop.exe\shell\open\command"; ValueType: string; ValueData: """{app}\open-workspace-desktop.exe"" ""%1"""

[Run]
Filename: "{app}\open-workspace-desktop.exe"; Description: "{cm:LaunchProgram,Open Workspace}"; Flags: nowait postinstall skipifsilent

[Code]
// Remove an extension default on uninstall only when it still points
// at our ProgId. If the user picked another app for the extension
// after installing, their choice must survive our uninstall.
procedure RemoveOurExtensionDefault(const Ext, ProgId: String);
var
  Current: String;
begin
  if RegQueryStringValue(HKCU, 'Software\Classes\.' + Ext, '', Current) then
    if Current = ProgId then
      RegDeleteValue(HKCU, 'Software\Classes\.' + Ext, '');
end;

procedure CurUninstallStepChanged(CurUninstallStep: TUninstallStep);
begin
  if CurUninstallStep = usUninstall then
  begin
    RemoveOurExtensionDefault('opendocs', 'OpenWorkspace.OpenDocs');
    RemoveOurExtensionDefault('opensheets', 'OpenWorkspace.OpenSheets');
    RemoveOurExtensionDefault('openslides', 'OpenWorkspace.OpenSlides');
    RemoveOurExtensionDefault('openforms', 'OpenWorkspace.OpenForms');
    RemoveOurExtensionDefault('openkeep', 'OpenWorkspace.OpenKeep');
    RemoveOurExtensionDefault('opentasks', 'OpenWorkspace.OpenTasks');
    RemoveOurExtensionDefault('openchat', 'OpenWorkspace.OpenChat');
    RemoveOurExtensionDefault('openautomate', 'OpenWorkspace.OpenAutomate');
    RemoveOurExtensionDefault('epdoc', 'OpenWorkspace.EpDoc');
    RemoveOurExtensionDefault('epsheet', 'OpenWorkspace.EpSheet');
    RemoveOurExtensionDefault('epslides', 'OpenWorkspace.EpSlides');
  end;
end;
