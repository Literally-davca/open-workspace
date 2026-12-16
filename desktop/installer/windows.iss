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

[Languages]
Name: "english"; MessagesFile: "compiler:Default.isl"
Name: "czech"; MessagesFile: "compiler:Languages\Czech.isl"

[Tasks]
Name: "desktopicon"; Description: "{cm:CreateDesktopIcon}"; GroupDescription: "{cm:AdditionalIcons}"; Flags: unchecked
Name: "autostart"; Description: "Start Open Workspace automatically when Windows starts"; GroupDescription: "Startup:"

[Files]
Source: "..\target\release\open-workspace-desktop.exe"; DestDir: "{app}"; Flags: ignoreversion
Source: "..\assets\icon.ico"; DestDir: "{app}"; Flags: ignoreversion

[Icons]
Name: "{group}\Open Workspace"; Filename: "{app}\open-workspace-desktop.exe"; IconFilename: "{app}\icon.ico"
Name: "{group}\Uninstall Open Workspace"; Filename: "{uninstallexe}"; IconFilename: "{app}\icon.ico"
Name: "{autodesktop}\Open Workspace"; Filename: "{app}\open-workspace-desktop.exe"; IconFilename: "{app}\icon.ico"; Tasks: desktopicon

[Registry]
Root: HKCU; Subkey: "Software\Microsoft\Windows\CurrentVersion\Run"; ValueType: string; ValueName: "OpenWorkspaceDesktop"; ValueData: """{app}\open-workspace-desktop.exe"""; Flags: uninsdeletevalue; Tasks: autostart

[Run]
Filename: "{app}\open-workspace-desktop.exe"; Description: "{cm:LaunchProgram,Open Workspace}"; Flags: nowait postinstall skipifsilent
