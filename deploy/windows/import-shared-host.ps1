param(
  [Parameter(Mandatory=$true)][string]$ResponsePath,
  [string[]]$FileRoots
)
$ErrorActionPreference='Stop'
. (Join-Path $PSScriptRoot 'shared-host-common.ps1')
$private=Join-Path $PSScriptRoot 'private'
if(-not (Test-Path -LiteralPath (Join-Path $private 'registration-request.json') -PathType Leaf)){throw 'Prepare this kit on this Windows computer before importing a cloud response.'}
if(Test-Path -LiteralPath (Join-Path $private 'settings.json')){throw 'Settings already exist. This import never overwrites an existing deployment.'}
if(-not (Test-Path -LiteralPath $ResponsePath -PathType Leaf)){throw 'Cloud response JSON file is missing.'}
$response=(Get-Item -LiteralPath $ResponsePath).FullName
if(-not $FileRoots -or $FileRoots.Count -eq 0){
  $pending=Get-Content -LiteralPath (Join-Path $private 'enrollment.json') -Raw | ConvertFrom-Json
  $FileRoots=@($pending.fileRoots)
}
$node=Get-SharedHostNode
$local=Get-SharedHostEnvironment -Node $node -FileRoots $FileRoots
Assert-SharedHostPortFree
Set-SharedHostPrivateAcl -Directory $private
$result=Invoke-SharedHostEnrollment -Node $node -Action import -InputData @{responsePath=$response;local=$local}
Write-Output "Imported $($result.id) ($($result.nickname)) at $($result.publicUrl)."
Write-Output "Settings are ready. Review them locally, then run install-tasks.ps1 to register $($result.taskPrefix)-bridge and -tunnel."
