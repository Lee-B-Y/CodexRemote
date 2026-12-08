$ErrorActionPreference='Stop'
$account=[System.Security.Principal.WindowsIdentity]::GetCurrent().Name
$settings=Get-Content -LiteralPath (Join-Path $PSScriptRoot 'private\settings.json') -Raw | ConvertFrom-Json
$prefix='Lee-CodexRemote'
if($settings.taskPrefix){
  if($settings.serverId -cnotmatch '^[a-z][a-z0-9-]{0,23}$' -or $settings.taskPrefix -cne ('CodexRemote-'+$settings.serverId)){throw 'Invalid shared-host task prefix or server ID'}
  $sid=[System.Security.Principal.WindowsIdentity]::GetCurrent().User.Value
  if($settings.account -cne $account -or $settings.accountSid -ne $sid){throw 'Install under the same interactive Windows account that imported this host'}
  . (Join-Path $PSScriptRoot 'shared-host-common.ps1')
  $null=Get-SharedHostEnvironment -Node $settings.node -FileRoots $settings.fileRoots
  Assert-SharedHostPortFree
  $prefix=$settings.taskPrefix
}elseif($account -notmatch '\\Lee$'){throw 'Install legacy tasks under the Lee interactive account'}
$launcher=Join-Path $PSScriptRoot 'launch-hidden.vbs'
$hostPath=Join-Path $env:SystemRoot 'System32\wscript.exe'
if(-not (Test-Path -LiteralPath $hostPath)){throw 'Windows Script Host is unavailable; do not replace it with a visible console host'}
foreach($key in @('HKCU:\Software\Microsoft\Windows Script Host\Settings','HKLM:\Software\Microsoft\Windows Script Host\Settings')){
  if((Get-ItemProperty -Path $key -Name Enabled -ErrorAction SilentlyContinue).Enabled -eq 0){throw 'Windows Script Host is disabled by policy; do not change security policy'}
}
$principal=New-ScheduledTaskPrincipal -UserId $account -LogonType Interactive -RunLevel Limited
$trigger=@(
  (New-ScheduledTaskTrigger -AtLogOn -User $account),
  (New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(1) -RepetitionInterval (New-TimeSpan -Minutes 1))
)
# IgnoreNew skips the periodic trigger while healthy; it also restores a killed launcher.
$options=New-ScheduledTaskSettingsSet -MultipleInstances IgnoreNew -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit ([TimeSpan]::Zero) -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1) -Hidden
# Preflight both names before registering either task.
foreach($role in @('bridge','tunnel')){
  $name=$prefix+'-'+$role
  if(Get-ScheduledTask -TaskName $name -ErrorAction SilentlyContinue){throw "Task already exists: $name; inspect before replacing"}
}
$registered=@()
try{
  foreach($role in @('bridge','tunnel')){
    $name=$prefix+'-'+$role
    $arguments='//B //Nologo "'+$launcher+'" '+$role
    $action=New-ScheduledTaskAction -Execute $hostPath -Argument $arguments -WorkingDirectory (Split-Path (Split-Path $PSScriptRoot))
    Register-ScheduledTask -TaskName $name -Action $action -Trigger $trigger -Principal $principal -Settings $options -Description "$prefix $role; interactive login only; dedicated reverse tunnel" | Out-Null
    $registered+=$name
  }
  & (Join-Path $PSScriptRoot 'install-maintenance.ps1')
}catch{
  foreach($name in $registered){Unregister-ScheduledTask -TaskName $name -Confirm:$false -ErrorAction Continue}
  throw
}
