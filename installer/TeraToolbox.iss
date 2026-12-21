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

[Code]
// ---------------------------------------------------------------------------
// Uninstall: close check, "keep my mods?" question, and full folder removal.
// Self-updates add files the uninstaller never installed, so we clean the
// whole folder ourselves instead of leaving it behind.
// ---------------------------------------------------------------------------
var
  RemoveUserData: Boolean;

function AppDir(): String;
begin
  Result := ExpandConstant('{app}');
end;

// Toolbox runs as admin, so we can't see or close its processes from here.
// A folder that holds a running .exe can't be renamed, so try that instead.
function ToolboxRunning(): Boolean;
var
  Probe, Moved: String;
begin
  Result := False;
  Probe := AppDir() + '\node_modules\electron';
  if DirExists(Probe) then
  begin
    Moved := Probe + '.uninstall-check';
    if RenameFile(Probe, Moved) then
      RenameFile(Moved, Probe)
    else
      Result := True;
  end;
end;

// When started from Toolbox's Settings, Toolbox is still closing for a moment.
// Wait for it quietly before asking the user to close it.
function WaitForToolboxToClose(Seconds: Integer): Boolean;
var
  Tries: Integer;
begin
  Result := not ToolboxRunning();
  Tries := 0;
  while (not Result) and (Tries < Seconds * 2) do
  begin
    Sleep(500);
    Result := not ToolboxRunning();
    Tries := Tries + 1;
  end;
end;

function InitializeUninstall(): Boolean;
begin
  Result := True;
  if WaitForToolboxToClose(8) then
    Exit;
  while ToolboxRunning() do
  begin
    if UninstallSilent() then
    begin
      Result := False;
      Exit;
    end;
    if MsgBox('TERA Toolbox is still running.' + #13#10 + #13#10 +
              'Close it first (right-click its tray icon and choose Quit), then click Retry.',
              mbError, MB_RETRYCANCEL) = IDCANCEL then
    begin
      Result := False;
      Exit;
    end;
  end;
end;

procedure DeleteAppFolder(KeepUserData: Boolean);
var
  FindRec: TFindRec;
  Dir, Name: String;
begin
  Dir := AppDir();
  if not KeepUserData then
  begin
    DelTree(Dir, True, True, True);
    Exit;
  end;

  if FindFirst(Dir + '\*', FindRec) then
  begin
    try
      repeat
        Name := FindRec.Name;
        if (Name <> '.') and (Name <> '..') and
           (CompareText(Name, 'mods') <> 0) and (CompareText(Name, 'config.json') <> 0) then
        begin
          if FindRec.Attributes and FILE_ATTRIBUTE_DIRECTORY <> 0 then
            DelTree(Dir + '\' + Name, True, True, True)
          else
            DeleteFile(Dir + '\' + Name);
        end;
      until not FindNext(FindRec);
    finally
      FindClose(FindRec);
    end;
  end;
end;

procedure CurUninstallStepChanged(CurUninstallStep: TUninstallStep);
begin
  if CurUninstallStep = usUninstall then
  begin
    if UninstallSilent() then
      RemoveUserData := False
    else
      RemoveUserData := MsgBox('Also delete your mods and settings?' + #13#10 + #13#10 +
                               'Yes: remove everything.' + #13#10 +
                               'No: keep your mods and settings, so they are still there if you install TERA Toolbox again.',
                               mbConfirmation, MB_YESNO or MB_DEFBUTTON2) = IDYES;
  end;

  if CurUninstallStep = usPostUninstall then
    DeleteAppFolder(not RemoveUserData);
end;
