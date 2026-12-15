[Setup]
AppId={{7D9E4A21-8C44-4B79-9E55-4E6B1E02A8B4}
AppName=OpenWorkspace Desktop
#ifndef AppVersion
#define AppVersion "0.1.0"
#endif
AppVersion={#AppVersion}
AppPublisher=Empty Pockets / OpenWorkspace
AppPublisherURL=https://github.com/Literally-davca/open-workspace
DefaultDirName={autopf}\OpenWorkspace Desktop
DefaultGroupName=OpenWorkspace Desktop
PrivilegesRequired=lowest
PrivilegesRequiredOverridesAllowed=dialog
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
Name: "autostart"; Description: "Start OpenWorkspace Desktop automatically when Windows starts"; GroupDescription: "Startup:"

[Files]
Source: "..\target\release\open-workspace-desktop.exe"; DestDir: "{app}"; Flags: ignoreversion

[Icons]
Name: "{group}\OpenWorkspace Desktop"; Filename: "{app}\open-workspace-desktop.exe"
Name: "{group}\Uninstall OpenWorkspace Desktop"; Filename: "{uninstallexe}"
Name: "{autodesktop}\OpenWorkspace Desktop"; Filename: "{app}\open-workspace-desktop.exe"; Tasks: desktopicon

[Registry]
Root: HKCU; Subkey: "Software\Microsoft\Windows\CurrentVersion\Run"; ValueType: string; ValueName: "OpenWorkspaceDesktop"; ValueData: """{app}\open-workspace-desktop.exe"""; Flags: uninsdeletevalue; Tasks: autostart

[Run]
Filename: "{app}\open-workspace-desktop.exe"; Description: "{cm:LaunchProgram,OpenWorkspace Desktop}"; Flags: nowait postinstall skipifsilent
