param([string]$ExistingWindowsDirectory)
$ErrorActionPreference='Stop'
if($ExistingWindowsDirectory){
  $cmrTarget=(Resolve-Path -LiteralPath $ExistingWindowsDirectory).Path
  if($cmrTarget -ieq $PSScriptRoot){throw 'Omit ExistingWindowsDirectory when installing in place'}
  . (Join-Path $PSScriptRoot 'shared-app-server-common.ps1')
  $cmrTargetSettings=Get-Content -LiteralPath (Join-Path $cmrTarget 'private\settings.json') -Raw | ConvertFrom-Json
  $cmrTargetPrefix=Get-SharedTaskPrefix $cmrTargetSettings
  $null=Assert-SharedRoleTask $cmrTarget $cmrTargetPrefix 'bridge'
  $cmrTargetPin=Join-Path $cmrTarget 'maintenance-release.pub.pem'
  if((Test-Path -LiteralPath $cmrTargetPin) -and (Get-SharedFileSha256 $cmrTargetPin) -cne (Get-SharedFileSha256 (Join-Path $PSScriptRoot 'maintenance-release.pub.pem'))){throw 'The existing update publisher is different'}
  $cmrBootstrap=@('desktop-runtime.mjs','shared-app-server-helpers.mjs','shared-app-server-common.ps1',
    'launch-hidden.vbs','supervisor.mjs','install-maintenance.ps1','maintenance.mjs','maintenance-core.mjs',
    'maintenance-launch.ps1','maintenance-roles.ps1','maintenance-release.pub.pem')
  $cmrBackup=Join-Path $cmrTarget ('private\maintenance-bootstrap-'+[guid]::NewGuid().ToString('N'))
  $null=[IO.Directory]::CreateDirectory($cmrBackup)
  foreach($cmrFile in $cmrBootstrap){
    $cmrDestination=Join-Path $cmrTarget $cmrFile
    $cmrSource=Join-Path $PSScriptRoot $cmrFile
    if(Test-Path -LiteralPath $cmrDestination){
      Copy-Item -LiteralPath $cmrDestination -Destination $cmrBackup
      Copy-SharedFileAtomic $cmrSource $cmrDestination
    }else{
      [IO.File]::Copy($cmrSource,$cmrDestination,$false)
    }
  }
  & (Join-Path $cmrTarget 'install-maintenance.ps1')
  return
}
. (Join-Path $PSScriptRoot 'shared-app-server-common.ps1')
$cmrIdentity=[Security.Principal.WindowsIdentity]::GetCurrent()
$cmrSettings=Get-Content -LiteralPath (Join-Path $PSScriptRoot 'private\settings.json') -Raw | ConvertFrom-Json
$cmrPrefix=Get-SharedTaskPrefix $cmrSettings
$null=Assert-SharedRoleTask $PSScriptRoot $cmrPrefix 'bridge'
$cmrName=$cmrPrefix+'-maintenance'
if(Get-ScheduledTask -TaskName $cmrName -ErrorAction SilentlyContinue){
  $null=Assert-SharedRoleTask $PSScriptRoot $cmrPrefix 'maintenance'
  return
}
foreach($cmrFile in @('maintenance.mjs','maintenance-core.mjs','maintenance-launch.ps1','maintenance-roles.ps1','maintenance-release.pub.pem')){
  if(-not (Test-Path -LiteralPath (Join-Path $PSScriptRoot $cmrFile) -PathType Leaf)){throw "Missing maintenance file $cmrFile"}
}
$cmrPrincipal=New-ScheduledTaskPrincipal -UserId $cmrIdentity.Name -LogonType Interactive -RunLevel Limited
$cmrTrigger=@((New-ScheduledTaskTrigger -AtLogOn -User $cmrIdentity.Name),
  (New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(1) -RepetitionInterval (New-TimeSpan -Minutes 10)))
$cmrOptions=New-ScheduledTaskSettingsSet -MultipleInstances IgnoreNew -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit (New-TimeSpan -Minutes 8) -Hidden
$cmrHost=Join-Path $env:SystemRoot 'System32\wscript.exe'
$cmrArgs='//B //Nologo "'+(Join-Path $PSScriptRoot 'launch-hidden.vbs')+'" maintenance'
$cmrAction=New-ScheduledTaskAction -Execute $cmrHost -Argument $cmrArgs -WorkingDirectory $PSScriptRoot
Register-ScheduledTask -TaskName $cmrName -Action $cmrAction -Trigger $cmrTrigger -Principal $cmrPrincipal -Settings $cmrOptions -Description 'CodexRemote signed background maintenance for this Windows user' | Out-Null
Start-ScheduledTask -TaskName $cmrName
