param([ValidateSet('supervisor','launcher')][string]$Scope='supervisor')
$ErrorActionPreference='Stop'
$root=Split-Path $PSScriptRoot
$private=Join-Path $root 'deploy\windows\private'
$settings=Get-Content (Join-Path $private 'settings.json') -Raw | ConvertFrom-Json
$supervisor=Join-Path $root 'deploy\windows\supervisor.mjs'
$targets=foreach($role in @('bridge','tunnel')){
  $record=Get-Content (Join-Path $private ($role+'.lock.json')) -Raw | ConvertFrom-Json
  $child=Get-Content (Join-Path $private ($role+'.child.json')) -Raw | ConvertFrom-Json
  $process=Get-CimInstance Win32_Process -Filter ('ProcessId = '+[int]$record.pid)
  if(-not $process -or $process.ExecutablePath -ine $settings.node -or
     $process.CommandLine -notmatch ([regex]::Escape($supervisor)+'"?\s+'+$role+'\s*$')){throw 'Refuse unverified parent PID'}
  if(([DateTimeOffset]$process.CreationDate.ToUniversalTime()).ToUnixTimeMilliseconds() -ne ([DateTimeOffset]$record.identity.createdAt).ToUnixTimeMilliseconds()){throw 'Parent creation time mismatch'}
  $targetPid=$record.pid
  if($Scope -eq 'launcher'){
    $launcher=Get-CimInstance Win32_Process -Filter ('ProcessId = '+[int]$process.ParentProcessId)
    $launchPath=Join-Path $root 'deploy\windows\launch.ps1'
    if(-not $launcher -or $launcher.ExecutablePath -ine $settings.powershell -or
       $launcher.CommandLine -notmatch ([regex]::Escape($launchPath)+'"?\s+-Role\s+'+$role+'\s*$')){throw 'Refuse unverified launcher PID'}
    $targetPid=$launcher.ProcessId
  }
  [pscustomobject]@{Role=$role;Parent=$targetPid;Supervisor=$record.pid;Child=$child.pid}
}
$timer=[Diagnostics.Stopwatch]::StartNew()
foreach($target in $targets){Stop-Process -Id $target.Parent -Force}
Start-Sleep -Seconds 1
$report=[ordered]@{at=[DateTime]::UtcNow.ToString('o');scope=$Scope;original=$targets;childrenSurvived=@();automaticRestart=$false}
foreach($target in $targets){$report.childrenSurvived+=@{role=$target.Role;alive=[bool](Get-Process -Id $target.Child -ErrorAction SilentlyContinue)}}
while($timer.Elapsed.TotalSeconds -lt 100){
  Start-Sleep -Seconds 2
  $replacements=@()
  try{
    foreach($target in $targets){
      $parent=Get-Content (Join-Path $private ($target.Role+'.lock.json')) -Raw | ConvertFrom-Json
      $child=Get-Content (Join-Path $private ($target.Role+'.child.json')) -Raw | ConvertFrom-Json
      if($parent.pid -eq $target.Supervisor -or $child.pid -eq $target.Child){throw 'Still waiting for scheduled task recovery'}
      if(Get-Process -Id $target.Child -ErrorAction SilentlyContinue){throw 'Verified orphan still running'}
      $replacements+=@{role=$target.Role;parent=$parent.pid;child=$child.pid}
    }
    $health=Invoke-RestMethod https://codex.hitlee.de5.net/health -TimeoutSec 3
    if($health.ok -and $health.desktopIpcReady){
      $report.automaticRestart=$true;$report.seconds=$timer.Elapsed.TotalSeconds;$report.replacements=$replacements
      break
    }
  }catch{}
}
$filename=Join-Path $root ('evidence\'+$Scope+'-recovery.json')
$report | ConvertTo-Json -Depth 6 | Set-Content -LiteralPath $filename -Encoding utf8
$report | ConvertTo-Json -Depth 6
if(-not $report.automaticRestart){throw 'Automatic supervisor recovery did not complete within 100 seconds; inspect the two dedicated tasks'}
