param(
  [Parameter(Mandatory=$true)][ValidatePattern('^[a-z][a-z0-9-]{0,23}$')][string]$Id,
  [Parameter(Mandatory=$true)][string]$Nickname,
  [string[]]$FileRoots
)
$ErrorActionPreference='Stop'
. (Join-Path $PSScriptRoot 'shared-host-common.ps1')
$private=Join-Path $PSScriptRoot 'private'
if(Test-Path -LiteralPath $private){throw 'A private directory already exists. Use a freshly extracted kit for a new host; existing credentials are never overwritten.'}
$node=Get-SharedHostNode
$local=Get-SharedHostEnvironment -Node $node -FileRoots $FileRoots
Assert-SharedHostPortFree
New-Item -ItemType Directory -Path $private -ErrorAction Stop | Out-Null
Set-SharedHostPrivateAcl -Directory $private
$result=Invoke-SharedHostEnrollment -Node $node -Action prepare -InputData @{id=$Id;nickname=$Nickname;local=$local}
Write-Output "Prepared $($result.id) ($($result.nickname))."
Write-Output "Private cloud registration request: $($result.requestPath)"
Write-Output 'Send that file only to the trusted cloud operator. It contains the pairing token. Keep id_ed25519 on this Windows computer.'
