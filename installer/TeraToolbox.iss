; TERA Toolbox (Malevyn/tera-toolbox-dev) installer
; Built automatically by .github/workflows/release.yml with Inno Setup 6.
; To build by hand on Windows: install Inno Setup 6, then run
;   ISCC.exe /DAppVersion=1.0.0 installer\TeraToolbox.iss

#ifndef AppVersion
  #define AppVersion "1.0.0"
#endif

#define AppName "TERA Toolbox"
#define AppExe "TeraToolbox.exe"
#define RepoUrl "https://github.com/Malevyn/tera-toolbox-dev"

[Setup]
AppId={{14142255-EEEC-408D-916E-822C9DE392FE}
AppName={#AppName}
AppVersion={#AppVersion}
AppVerName={#AppName} {#AppVersion}
AppPublisher=Malevyn
AppPublisherURL={#RepoUrl}
AppSupportURL={#RepoUrl}/issues
AppUpdatesURL={#RepoUrl}/releases
; Installed per user so Toolbox can update its own files without extra permissions
PrivilegesRequired=lowest
DefaultDirName={localappdata}\TeraToolbox
DefaultGroupName={#AppName}
DisableProgramGroupPage=yes
UsePreviousAppDir=yes
OutputDir=Output
OutputBaseFilename=TeraToolboxSetup
SetupIconFile=..\bin\gui\assets\icon.ico
UninstallDisplayIcon={app}\{#AppExe}
UninstallDisplayName={#AppName}
Compression=lzma2/max
SolidCompression=yes
WizardStyle=modern
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
CloseApplications=yes
RestartApplications=no

[Tasks]
Name: "desktopicon"; Description: "{cm:CreateDesktopIcon}"; GroupDescription: "{cm:AdditionalIcons}"

[Files]
; Toolbox itself (always updated)
Source: "..\*"; DestDir: "{app}"; Excludes: "\.git,\.git\*,\.github\*,\installer\*,\mods\*,\config.json,\.gitignore,\.gitattributes,\build_manifest.py"; Flags: recursesubdirs createallsubdirs ignoreversion
; Your settings and mods are kept when you install over an existing copy
Source: "..\config.json"; DestDir: "{app}"; Flags: onlyifdoesntexist uninsneveruninstall
Source: "..\mods\*"; DestDir: "{app}\mods"; Flags: recursesubdirs createallsubdirs onlyifdoesntexist uninsneveruninstall

[Icons]
Name: "{group}\{#AppName}"; Filename: "{app}\{#AppExe}"; WorkingDir: "{app}"
Name: "{group}\{#AppName} (command line)"; Filename: "{app}\TeraToolboxCLI.exe"; WorkingDir: "{app}"
Name: "{group}\Uninstall {#AppName}"; Filename: "{uninstallexe}"
Name: "{autodesktop}\{#AppName}"; Filename: "{app}\{#AppExe}"; WorkingDir: "{app}"; Tasks: desktopicon

[Run]
; TeraToolbox.exe asks for admin rights itself, so start it through the shell
Filename: "{app}\{#AppExe}"; Description: "{cm:LaunchProgram,{#AppName}}"; WorkingDir: "{app}"; Flags: postinstall nowait skipifsilent shellexec

[UninstallDelete]
; Electron is downloaded on first start, so the uninstaller doesn't know about it
Type: filesandordirs; Name: "{app}\node_modules\electron"
