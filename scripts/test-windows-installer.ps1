# Exercise the published wizard on a disposable Windows runner. The test installs
# a real copy, then reopens setup in maintenance mode with a simulated older version.
param(
  [Parameter(Mandatory)][ValidateSet('original', 'preview')][string]$Channel,
  [Parameter(Mandatory)][string]$Installer
)
$ErrorActionPreference = 'Stop'
if ($env:RUNNER_ENVIRONMENT -ne 'github-hosted' -or -not $env:RUNNER_TEMP) {
  throw 'Run the installation test on a disposable GitHub-hosted Windows runner.'
}
$setup = (Get-Item -LiteralPath $Installer).FullName
$folder = Join-Path $env:RUNNER_TEMP "轻岛 QA $Channel"
$moved = Join-Path $env:RUNNER_TEMP "轻岛 moved $Channel"
if ($Channel -eq 'original') {
  $binary = 'Qingdao.exe'
  $scheme = 'qingdao'
  $uninstall = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\ac3646b8-59ba-589d-9c6f-4c69eeeddcf0'
} else {
  $binary = 'qingdao-preview.exe'
  $scheme = 'qingdao-preview'
  $uninstall = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\Qingdao Preview'
}
if ((Test-Path -LiteralPath $uninstall) -or (Test-Path -LiteralPath $folder) -or (Test-Path -LiteralPath $moved)) {
  throw 'The isolated installation requires an unused directory and registry entry.'
}
# The runner has no interactive desktop. Address the NSIS dialog on its
# own thread so the real wizard can run and be tested entirely off-screen.
Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;
public class WizardControl {
  public IntPtr Handle;
  public int Id;
  public string ClassName, Label;
  public bool Enabled, Radio, CheckBox;
  delegate bool Visit(IntPtr h, IntPtr ignored);
  [DllImport("user32.dll")] static extern bool EnumThreadWindows(uint thread, Visit visit, IntPtr ignored);
  [DllImport("user32.dll")] static extern bool EnumChildWindows(IntPtr parent, Visit visit, IntPtr ignored);
  [DllImport("user32.dll")] static extern IntPtr GetDlgItem(IntPtr h,int id);
  [DllImport("user32.dll")] static extern IntPtr GetParent(IntPtr h);
  [DllImport("user32.dll")] static extern int GetWindowLong(IntPtr h,int index);
  [DllImport("user32.dll")] static extern int GetDlgCtrlID(IntPtr h);
  [DllImport("user32.dll")] static extern bool IsWindowEnabled(IntPtr h);
  [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern int GetClassName(IntPtr h,StringBuilder text,int capacity);
  [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern IntPtr SendMessageTimeout(IntPtr h,uint msg,IntPtr a,StringBuilder b,uint flags,uint ms,out IntPtr result);
  [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern IntPtr SendMessage(IntPtr h,uint msg,IntPtr a,string b);
  [DllImport("user32.dll")] static extern IntPtr SendMessage(IntPtr h,uint msg,IntPtr a,IntPtr b);
  [DllImport("user32.dll",SetLastError=true)] static extern bool PostMessage(IntPtr h,uint msg,IntPtr a,IntPtr b);
  static string ClassOf(IntPtr h) {
    var name=new StringBuilder(64);
    GetClassName(h,name,name.Capacity);
    return name.ToString();
  }
  public static List<WizardControl> Read(Process process) {
    IntPtr root=IntPtr.Zero;
    foreach (ProcessThread thread in process.Threads) {
      EnumThreadWindows((uint)thread.Id,(h,unused)=>{
        if(ClassOf(h)=="#32770" && GetDlgItem(h,1)!=IntPtr.Zero) { root=h; return false; }
        return true;
      },IntPtr.Zero);
      if(root!=IntPtr.Zero) break;
    }
    var result=new List<WizardControl>();
    if(root==IntPtr.Zero) return result;
    EnumChildWindows(root,(h,unused)=>{
      for(var parent=h; parent!=root && parent!=IntPtr.Zero; parent=GetParent(parent))
        if((GetWindowLong(parent,-16) & 0x10000000)==0) return true;
      string name=ClassOf(h);
      var label=new StringBuilder(512);
      if(name=="Button" || name=="Edit" || name=="Static")
        SendMessageTimeout(h,0xD,(IntPtr)label.Capacity,label,2,100,out var ignored);
      int kind=GetWindowLong(h,-16) & 15;
      result.Add(new WizardControl { Handle=h, ClassName=name, Label=label.ToString(), Id=GetDlgCtrlID(h),
        Enabled=IsWindowEnabled(h), Radio=name=="Button" && (kind==4 || kind==9),
        CheckBox=name=="Button" && (kind==2 || kind==3 || kind==5 || kind==6) });
      return true;
    },IntPtr.Zero);
    return result;
  }
  public void SetValue(string text) { SendMessage(Handle,0xC,IntPtr.Zero,text); }
  public void Check(bool value) { SendMessage(Handle,0xF1,(IntPtr)(value?1:0),IntPtr.Zero); }
  public bool Checked() { return SendMessage(Handle,0xF0,IntPtr.Zero,IntPtr.Zero)!=IntPtr.Zero; }
  public void Click() {
    // Off-screen dialogs may not be active for BM_CLICK. Queue the button's
    // WM_COMMAND / BN_CLICKED notification on the owning dialog thread.
    var parent=GetParent(Handle);
    if(parent==IntPtr.Zero) throw new InvalidOperationException("Wizard button no longer has a dialog.");
    if(!PostMessage(parent,0x111,(IntPtr)Id,Handle))
      throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error());
  }
}
'@
function Get-WizardControls($process, [string]$mode) {
  $process.Refresh()
  if ($process.HasExited) { throw "Wizard exited before Finish during $mode (exit code $($process.ExitCode))." }
  [WizardControl]::Read($process)
}
function Wait-WizardExit($process, $finish, $launch, [string]$mode, [TimeSpan]$timeout) {
  $clock = [Diagnostics.Stopwatch]::StartNew()
  $lastState = 'Finish click queued'
  while ($true) {
    $remaining = $timeout.TotalMilliseconds - $clock.Elapsed.TotalMilliseconds
    $interval = [int][Math]::Ceiling([Math]::Clamp($remaining, 0, 5000))
    if ($process.WaitForExit($interval)) { break }
    # Observe the result of the one click. Never send another IDOK if the
    # installer shows a new page or a modal confirmation while exiting.
    try {
      $process.Refresh()
      $controls = @([WizardControl]::Read($process))
    } catch {
      if ($process.HasExited) { break }
      throw
    }
    $sameFinish = $controls | Where-Object { $_.Handle -eq $finish.Handle -and $_.Label -match 'Finish|完成' } | Select-Object -First 1
    $sameLaunch = $controls | Where-Object { $_.Handle -eq $launch.Handle -and $_.CheckBox } | Select-Object -First 1
    $state = if ($sameFinish -and $sameLaunch) {
      "still on the same Finish page (Finish enabled=$($sameFinish.Enabled))"
    } elseif ($controls.Count) {
      "different dialog controls: $(($controls.Label | Where-Object { $_ }) -join ' / ')"
    } else {
      'no wizard controls; setup process is still running'
    }
    if ($state -ne $lastState) {
      Write-Host "Wizard $mode after Finish ($([int]$clock.Elapsed.TotalSeconds)s): $state"
      $lastState = $state
    }
    if ($clock.Elapsed -ge $timeout) {
      if ($process.HasExited) { break }
      throw "Wizard exit timed out during $mode after $($timeout.TotalSeconds)s; $lastState."
    }
  }
  if ($process.ExitCode -ne 0) { throw "Wizard returned exit code $($process.ExitCode) after Finish during $mode." }
  Write-Host "Wizard $mode exited successfully $([int]$clock.Elapsed.TotalSeconds)s after Finish."
}
function Test-Wizard([string]$mode, [string]$destination, [string]$installerPath = $setup) {
  Write-Host "Testing $mode installation at $destination"
  $process = Start-Process -FilePath $installerPath -PassThru -WindowStyle Hidden
  $chosen = $false
  $sawDirectory = $false
  $sawProgress = $false
  $lastPage = ''
  # The bundled Agent runtime adds thousands of files to extract and move.
  $deadline = [datetime]::UtcNow.AddMinutes(10)
  try {
    while ([datetime]::UtcNow -lt $deadline) {
      Start-Sleep -Milliseconds 120
      $controls = @(Get-WizardControls $process $mode)
      $next = $controls | Where-Object { $_.Id -eq 1 -and $_.ClassName -eq 'Button' } | Select-Object -First 1
      if ($controls | Where-Object ClassName -eq 'msctls_progress32') {
        if (-not $sawProgress) { Write-Host 'Reached the installation progress page.' }
        $sawProgress = $true
      }
      if (-not $next -or -not $next.Enabled) { continue }
      $radios = @($controls | Where-Object Radio)
      $replace = $radios | Where-Object Label -match 'Replace the existing|覆盖已有版本' | Select-Object -First 1
      $change = $radios | Where-Object Label -match 'Move Qingdao|Remove the old program|更换安装位置' | Select-Object -First 1
      $currentUser = $radios | Where-Object { $_.Id -eq 1202 -and $_.Label -match 'Only for me|just for me|仅为我' } | Select-Object -First 1
      $dir = $controls | Where-Object { $_.Id -eq 1019 -and $_.ClassName -eq 'Edit' } | Select-Object -First 1
      $page = "$($next.Label)/$($replace.Handle)/$($dir.Handle)/$(($controls | Where-Object ClassName -eq '#32770').Handle -join ',')"
      if ($lastPage -eq $page) { continue }
      if ($replace) {
        if ($mode -eq 'first' -or -not $change) { throw 'Unexpected maintenance choices.' }
        $option = if ($mode -eq 'move') { $change } else { $replace }
        Write-Host "Choosing $($option.Label)"
        foreach ($radio in $radios) { $radio.Check($radio.Handle -eq $option.Handle) }
        $option.Click()
        Start-Sleep -Milliseconds 100
        $chosen = $true
      } elseif ($currentUser) {
        foreach ($radio in $radios) { $radio.Check($radio.Handle -eq $currentUser.Handle) }
        $currentUser.Click()
      } elseif ($dir) {
        Write-Host "Directory picker opened at $($dir.Label)"
        if ($mode -eq 'replace' -and $dir.Label -ne $destination) { throw "Overwrite lost its original directory: $($dir.Label)" }
        if ($mode -ne 'replace') { $dir.SetValue($destination) }
        $sawDirectory = $true
      } elseif ($next.Label -match 'Finish|完成') {
        # NSIS changes the outer Next button before populating the finish page.
        # Wait for the launch checkbox, including when a shortcut uses Explorer.
        $launch = $controls | Where-Object { $_.CheckBox -and $_.Label -match 'Run|Launch|启动|运行' } | Select-Object -First 1
        if (-not $launch) { continue }
        Write-Host "Reached the finish page during $mode."
        foreach ($control in $controls | Where-Object CheckBox) { $control.Check($false) }
        if ($launch.Checked()) { throw 'The wizard did not clear the launch checkbox.' }
        $next.Click()
        Wait-WizardExit $process $next $launch $mode ([TimeSpan]::FromMinutes(3))
        if ($mode -ne 'first' -and -not $chosen) { throw 'No maintenance choice appeared.' }
        if ($mode -ne 'replace' -and -not $sawDirectory) { throw 'No directory picker appeared.' }
        if (-not $sawProgress) { throw 'No native installation progress appeared.' }
        return
      } elseif ($next.Label -notmatch 'Next|Install|下一步|安装') {
        continue
      }
      $lastPage = $page
      $next.Click()
      Start-Sleep -Milliseconds 180
    }
    throw "Wizard timed out during $mode. Controls: $(($controls.Label) -join ' / ')"
  } finally {
    if (-not $process.HasExited) { $process.Kill(); $process.WaitForExit() }
    $process.Dispose()
  }
}
function Assert-Installed([string]$destination) {
  $locationKey = if ($Channel -eq 'original') { 'HKCU:\Software\ac3646b8-59ba-589d-9c6f-4c69eeeddcf0' } else { $uninstall }
  $registered = (Get-ItemPropertyValue -LiteralPath $locationKey -Name InstallLocation).Trim('"')
  $exe = Join-Path $destination $binary
  $handler = (Get-Item -LiteralPath "HKCU:\Software\Classes\$scheme\shell\open\command").GetValue('')
  if ($registered -ne $destination -or -not (Test-Path -LiteralPath $exe -PathType Leaf) -or -not $handler.Contains($exe)) {
    throw "Installed binary, registered directory or protocol does not match $destination."
  }
}
function Close-TestInstance([string]$destination) {
  # Each manual installation scenario starts with the previous copy exited.
  # Only this runner's private test executable can belong to the fixture.
  $exe = Join-Path $destination $binary
  if (-not $exe.StartsWith($env:RUNNER_TEMP + '\', [StringComparison]::OrdinalIgnoreCase)) { throw 'Test executable outside runner temp.' }
  $name = [IO.Path]::GetFileNameWithoutExtension($binary)
  Start-Sleep -Seconds 2
  foreach ($app in @(Get-Process -Name $name -ErrorAction SilentlyContinue | Where-Object Path -eq $exe)) {
    Write-Host "Closing the test copy at $exe"
    try {
      if (-not $app.HasExited) {
        [void]$app.CloseMainWindow()
        if (-not $app.WaitForExit(1500)) { $app.Kill(); [void]$app.WaitForExit(5000) }
      }
    } catch [InvalidOperationException] { if (-not $app.HasExited) { throw } }
  }
}
function Test-SilentUpdate([string]$destination) {
  # Electron starts the updater from the running copy's working directory.
  Close-TestInstance $destination
  $trace = Join-Path $env:LOCALAPPDATA 'Qingdao\installer.log'
  $previousLines = @(Get-Content -LiteralPath $trace).Count
  $update = Start-Process -FilePath $setup -ArgumentList @('--updated', '/S', '--force-run') -WorkingDirectory $destination -WindowStyle Hidden -PassThru
  try {
    # The updated application outlives setup, so wait for the installer PID only.
    if (-not $update.WaitForExit(600000)) { throw 'Silent update timed out in the installed application directory.' }
    if ($update.ExitCode -ne 0) { throw "Silent update exited with code $($update.ExitCode)." }
  } finally {
    if (-not $update.HasExited) { $update.Kill(); $update.WaitForExit() }
    $update.Dispose()
  }
  Assert-Installed $destination
  $updateTrace = (Get-Content -LiteralPath $trace | Select-Object -Skip $previousLines) -join "`n"
  foreach ($stage in @('update display launched', 'previous program directory saved on the same volume', 'updated application launch requested')) {
    if (-not $updateTrace.Contains($stage)) { throw "Silent update did not reach '$stage'. $updateTrace" }
  }
  Write-Host 'Verified silent update from the installed directory with the progress window, directory replacement and restart request.'
}
$firstInstaller = $setup
$testSilentUpdate = $Channel -eq 'original' -and [version](Get-Item -LiteralPath $setup).VersionInfo.ProductVersion -ge [version]'0.3.17'
if ($testSilentUpdate -and $env:QINGDAO_RELEASE_TAG) {
  # Test the direct upgrade offered to users of the currently published stable version.
  $stable = gh release view --repo $env:GITHUB_REPOSITORY --json tagName,assets | ConvertFrom-Json
  if ($LASTEXITCODE -ne 0 -or $stable.tagName -cnotmatch '^v(\d+\.\d+\.\d+)$') { throw 'Cannot determine the published stable release.' }
  $previousVersion = $Matches[1]
  if ([version]$previousVersion -lt [version]$env:QINGDAO_RELEASE_TAG.Substring(1)) {
    $name = "Qingdao-Setup-$previousVersion-x64.exe"
    $asset = $stable.assets | Where-Object name -ceq $name
    if ($asset.digest -cnotmatch '^sha256:[0-9a-f]{64}$') { throw 'Published installer is missing its digest.' }
    gh release download $stable.tagName --repo $env:GITHUB_REPOSITORY --pattern $name --dir $env:RUNNER_TEMP
    if ($LASTEXITCODE -ne 0) { throw 'Could not download the published installer.' }
    $firstInstaller = Join-Path $env:RUNNER_TEMP $name
    if ((Get-FileHash -LiteralPath $firstInstaller).Hash -ine $asset.digest.Substring(7)) { throw 'Published installer digest mismatch.' }
    Write-Host "Testing upgrade from the verified $previousVersion installer to $env:QINGDAO_RELEASE_TAG."
  }
}
Remove-Item Env:GH_TOKEN -ErrorAction SilentlyContinue
Test-Wizard 'first' $folder $firstInstaller
Assert-Installed $folder
if ($testSilentUpdate) {
  Test-SilentUpdate $folder
  $installedVersion = [version](Get-Item -LiteralPath (Join-Path $folder $binary)).VersionInfo.ProductVersion
  $targetVersion = [version](Get-Item -LiteralPath $setup).VersionInfo.ProductVersion
  if ($installedVersion.ToString(3) -ne $targetVersion.ToString(3)) { throw 'Silent update did not install the target version.' }
  Write-Host "Verified installed version $installedVersion after silent update."
}
Close-TestInstance $folder
Set-ItemProperty -LiteralPath $uninstall -Name DisplayVersion -Value '0.0.1'
Test-Wizard 'replace' $folder
Assert-Installed $folder
Close-TestInstance $folder
if ($Channel -eq 'original') {
  Test-Wizard 'move' $moved
  Assert-Installed $moved
  if (Test-Path -LiteralPath (Join-Path $folder $binary)) { throw 'Old executable remained after moving the installation.' }
}
Write-Host "Verified $Channel installation, custom folder, maintenance radio buttons, progress and protocol."
