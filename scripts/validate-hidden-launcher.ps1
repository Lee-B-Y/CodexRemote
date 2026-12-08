param([switch]$Live,[ValidateRange(0,60)][int]$ObserveSeconds=0)
$ErrorActionPreference='Stop'
$root=Split-Path $PSScriptRoot
if(-not ('CodexRemoteHiddenWindowProbe' -as [type])){
  Add-Type @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;
public static class CodexRemoteHiddenWindowProbe {
  public delegate bool Callback(IntPtr window, IntPtr parameter);
  [DllImport("user32.dll")] static extern bool EnumWindows(Callback callback, IntPtr parameter);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr window);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr window, out uint processId);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern int GetWindowText(IntPtr window, StringBuilder title, int size);
  public static string[] Visible() {
    var result=new List<string>();
    EnumWindows((window, parameter) => {
      if(IsWindowVisible(window)) {
        uint processId; GetWindowThreadProcessId(window, out processId);
        var title=new StringBuilder(2048); GetWindowText(window, title, title.Capacity);
        result.Add(processId.ToString()+"\t"+title.ToString());
      }
      return true;
    }, IntPtr.Zero);
    return result.ToArray();
  }
}
'@
}
function Get-VisibleOwnedWindow($Processes){
  $ids=@($Processes | ForEach-Object {[int]$_.ProcessId})
  foreach($entry in [CodexRemoteHiddenWindowProbe]::Visible()){
    $parts=$entry.Split(@([char]9),2)
    if([int]$parts[0] -in $ids){[pscustomobject]@{Pid=[int]$parts[0];Title=$parts[1]}}
  }
}
if($Live){
  $all=@(Get-CimInstance Win32_Process)
  $owned=@($all | Where-Object {$_.CommandLine -like ('*'+$root+'\deploy\windows\launch.ps1*') -or $_.CommandLine -like ('*'+$root+'\deploy\windows\launch-hidden.vbs*') -or $_.CommandLine -like ('*'+$root+'\deploy\windows\supervisor.mjs*')})
  do{
    $more=@($all | Where-Object {$_.ParentProcessId -in $owned.ProcessId -and $_.ProcessId -notin $owned.ProcessId})
    $owned+= $more
  }while($more.Count)
  $windows=@(Get-VisibleOwnedWindow $owned)
  $initialLaunchers=@($owned | Where-Object {$_.Name -eq 'powershell.exe' -and $_.CommandLine -like ('*'+$root+'\deploy\windows\launch.ps1*')})
  $newLaunchers=@{}
  $until=(Get-Date).AddSeconds($ObserveSeconds)
  while((Get-Date) -lt $until){
    $currentLaunchers=@(Get-CimInstance Win32_Process -Filter "Name='powershell.exe'" | Where-Object {$_.CommandLine -like ('*'+$root+'\deploy\windows\launch.ps1*')})
    foreach($process in $currentLaunchers){if($process.ProcessId -notin $initialLaunchers.ProcessId){$newLaunchers[[string]$process.ProcessId]=$process}}
    $windows+=@(Get-VisibleOwnedWindow ($owned+$currentLaunchers))
    Start-Sleep -Milliseconds 150
  }
  $report=[ordered]@{at=[DateTime]::UtcNow.ToString('o');observedSeconds=$ObserveSeconds;extraLauncherCount=$newLaunchers.Count;visibleWindows=$windows;processes=@($owned | Select-Object ProcessId,ParentProcessId,Name,CreationDate,CommandLine)}
  $report | ConvertTo-Json -Depth 5
  if($windows.Count){throw 'Visible CodexRemote process windows remain'}
  if($newLaunchers.Count){throw 'Extra PowerShell launcher appeared during observation'}
  exit 0
}
$wrapper=Join-Path $root 'deploy\windows\launch-hidden.vbs'
if(-not (Test-Path -LiteralPath $wrapper)){throw 'Missing hidden GUI launcher'}
$scratch=Join-Path $root ('evidence\hidden-launcher-test-'+[Guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $scratch | Out-Null
Copy-Item -LiteralPath $wrapper -Destination (Join-Path $scratch 'launch-hidden.vbs')
@'
param([ValidateSet('bridge','tunnel')][string]$Role)
$ErrorActionPreference='Stop'
[pscustomobject]@{pid=$PID;role=$Role} | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $PSScriptRoot 'child.json')
Start-Sleep -Seconds 8
exit 23
'@ | Set-Content -LiteralPath (Join-Path $scratch 'launch.ps1') -Encoding utf8
$wscript=Join-Path $env:SystemRoot 'System32\wscript.exe'
$hostProcess=Start-Process -FilePath $wscript -ArgumentList ('//B //Nologo "'+(Join-Path $scratch 'launch-hidden.vbs')+'" bridge') -WindowStyle Hidden -PassThru
$timer=[Diagnostics.Stopwatch]::StartNew()
do{
  if(Test-Path -LiteralPath (Join-Path $scratch 'child.json')){break}
  if($hostProcess.HasExited){throw ('GUI launcher exited before child started: '+$hostProcess.ExitCode)}
  Start-Sleep -Milliseconds 100
}while($timer.Elapsed.TotalSeconds -lt 10)
if(-not (Test-Path -LiteralPath (Join-Path $scratch 'child.json'))){throw 'Fixture child did not start'}
$child=Get-Content -LiteralPath (Join-Path $scratch 'child.json') -Raw | ConvertFrom-Json
if($child.role -ne 'bridge'){throw 'Role was not forwarded'}
if($hostProcess.HasExited){throw 'GUI host detached instead of waiting'}
$all=@(Get-CimInstance Win32_Process)
$processes=@($all | Where-Object {$_.ProcessId -eq $hostProcess.Id -or $_.ProcessId -eq $child.pid -or $_.ParentProcessId -eq $child.pid})
$visible=@(Get-VisibleOwnedWindow $processes)
if($visible.Count){throw ('Fixture displayed a visible window: '+($visible | ConvertTo-Json -Compress))}
$duplicate=Start-Process -FilePath $wscript -ArgumentList ('//B //Nologo "'+(Join-Path $scratch 'launch-hidden.vbs')+'" bridge') -WindowStyle Hidden -PassThru
if(-not $duplicate.WaitForExit(3500)){
  # Only the isolated fixture processes may be cleaned up after this regression fails.
  $fixtureProcesses=Get-CimInstance Win32_Process | Where-Object {$_.Name -eq 'powershell.exe' -and $_.CommandLine -like ('*'+$scratch+'\launch.ps1*')}
  foreach($fixtureProcess in $fixtureProcesses){Stop-Process -Id $fixtureProcess.ProcessId -Force -ErrorAction SilentlyContinue}
  throw 'Duplicate GUI host started or waited for a second PowerShell instead of exiting promptly'
}
$duplicate.Refresh()
if($duplicate.ExitCode -ne 0){throw ('Duplicate host exit code: '+$duplicate.ExitCode)}
$remaining=Get-Content -LiteralPath (Join-Path $scratch 'child.json') -Raw | ConvertFrom-Json
if($remaining.pid -ne $child.pid){throw 'Duplicate GUI host replaced the running fixture child'}
if(-not $hostProcess.WaitForExit(10000)){throw 'GUI host did not return after child exit'}
$hostProcess.Refresh()
if($hostProcess.ExitCode -ne 23){throw ('Child failure was not propagated: '+$hostProcess.ExitCode)}
$badProcess=Start-Process -FilePath $wscript -ArgumentList ('//B //Nologo "'+(Join-Path $scratch 'launch-hidden.vbs')+'" invalid') -WindowStyle Hidden -PassThru
if(-not $badProcess.WaitForExit(5000)){throw 'Invalid role did not fail promptly'}
$badProcess.Refresh()
if($badProcess.ExitCode -ne 64){throw ('Invalid role exit code: '+$badProcess.ExitCode)}
$report=[ordered]@{at=[DateTime]::UtcNow.ToString('o');fixture=$scratch;roleForwarded=$true;hostWaited=$true;duplicatePrevented=$true;duplicateExitCode=$duplicate.ExitCode;childExitCode=$hostProcess.ExitCode;invalidRoleExitCode=$badProcess.ExitCode;visibleWindows=$visible;processes=@($processes | Select-Object ProcessId,ParentProcessId,Name,CommandLine)}
$report | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath (Join-Path $scratch 'result.json') -Encoding utf8
$report | ConvertTo-Json -Depth 5
