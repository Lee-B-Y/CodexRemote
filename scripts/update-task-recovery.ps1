$ErrorActionPreference='Stop'
$root=Split-Path $PSScriptRoot
$backup=Join-Path $root ('deploy\windows\private\tasks-'+(Get-Date -Format yyyyMMdd-HHmmss))
New-Item -ItemType Directory -Path $backup | Out-Null
$account=[System.Security.Principal.WindowsIdentity]::GetCurrent().Name
foreach($name in @('Lee-CodexRemote-bridge','Lee-CodexRemote-tunnel')){
  Export-ScheduledTask -TaskName $name | Set-Content -LiteralPath (Join-Path $backup ($name+'.xml')) -Encoding utf8
  $trigger=@(
    (New-ScheduledTaskTrigger -AtLogOn -User $account),
    (New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(1) -RepetitionInterval (New-TimeSpan -Minutes 1))
  )
  Set-ScheduledTask -TaskName $name -Trigger $trigger | Out-Null
}
Write-Output $backup
