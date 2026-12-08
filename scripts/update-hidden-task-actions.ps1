$ErrorActionPreference='Stop'
$root=Split-Path $PSScriptRoot
$windows=Join-Path $root 'deploy\windows'
$launcher=Join-Path $windows 'launch.ps1'
$hidden=Join-Path $windows 'launch-hidden.vbs'
$hostPath=Join-Path $env:SystemRoot 'System32\wscript.exe'
$powershell=Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
$account=[System.Security.Principal.WindowsIdentity]::GetCurrent().Name
if($account -notmatch '\\Lee$'){throw 'Run under Lee interactive account'}
if(-not (Test-Path -LiteralPath $hostPath) -or -not (Test-Path -LiteralPath $hidden)){throw 'Hidden launcher or Windows Script Host is unavailable'}
foreach($key in @('HKCU:\Software\Microsoft\Windows Script Host\Settings','HKLM:\Software\Microsoft\Windows Script Host\Settings')){
  if((Get-ItemProperty -Path $key -Name Enabled -ErrorAction SilentlyContinue).Enabled -eq 0){throw 'Windows Script Host is disabled by policy; do not change security policy'}
}
# Validate both existing actions before backing up or changing either task.
$targets=@(foreach($role in @('bridge','tunnel')){
  $name='Lee-CodexRemote-'+$role
  $task=Get-ScheduledTask -TaskName $name
  $action=@($task.Actions)
  $oldArguments='-NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File "'+$launcher+'" -Role '+$role
  $newArguments='//B //Nologo "'+$hidden+'" '+$role
  if($action.Count -ne 1 -or
    -not (($action[0].Execute -ieq $powershell -and $action[0].Arguments -ceq $oldArguments) -or
          ($action[0].Execute -ieq $hostPath -and $action[0].Arguments -ceq $newArguments)) -or
    $action[0].WorkingDirectory -ine $root -or $task.Principal.UserId -notmatch '(^|\\)Lee$' -or
    [string]$task.Principal.LogonType -ne 'Interactive' -or [string]$task.Principal.RunLevel -ne 'Limited'){
    throw "Refuse to replace unrecognized task action or principal: $name"
  }
  [pscustomobject]@{Name=$name;Arguments=$newArguments;Xml=Export-ScheduledTask -TaskName $name}
})
$backup=Join-Path $windows ('private\tasks-hidden-'+(Get-Date -Format yyyyMMdd-HHmmss))
New-Item -ItemType Directory -Path $backup | Out-Null
foreach($target in $targets){$target.Xml | Set-Content -LiteralPath (Join-Path $backup ($target.Name+'.xml')) -Encoding utf8}
foreach($target in $targets){
  $action=New-ScheduledTaskAction -Execute $hostPath -Argument $target.Arguments -WorkingDirectory $root
  Set-ScheduledTask -TaskName $target.Name -Action $action | Out-Null
  [xml]$before=$target.Xml
  [xml]$after=Export-ScheduledTask -TaskName $target.Name
  $before.Task.RemoveChild($before.Task.Actions) | Out-Null
  $after.Task.RemoveChild($after.Task.Actions) | Out-Null
  if($before.OuterXml -cne $after.OuterXml){throw "Unexpected task changes beyond Actions: $($target.Name); inspect backup $backup"}
}
[pscustomobject]@{backup=$backup;tasks=$targets.Name;restartRequired=$true} | ConvertTo-Json
