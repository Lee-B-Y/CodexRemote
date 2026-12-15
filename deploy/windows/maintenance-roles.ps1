param(
  [Parameter(Mandatory)][ValidateSet('inspect','stop','start','extract')][string]$Action,
  [ValidateSet('bridge','appserver')][string]$Role,
  [string]$Archive,
  [string]$Destination
)
$ErrorActionPreference='Stop'
if($Action -eq 'extract'){
  Add-Type -AssemblyName System.IO.Compression.FileSystem
  $zip=[IO.Compression.ZipFile]::OpenRead($Archive)
  try{
    $entries=@($zip.Entries)
    if($entries.Count -gt 3000){throw 'Release contains too many entries'}
    $root=[IO.Path]::GetFullPath($Destination).TrimEnd('\')+'\'
    $names=New-Object 'System.Collections.Generic.HashSet[string]' ([StringComparer]::OrdinalIgnoreCase)
    $total=0L
    foreach($entry in $entries){
      $name=$entry.FullName.Replace('\','/')
      if($name -notmatch '^[A-Za-z0-9._@/-]+$' -or $name -match '(^|/)(\.{1,2}|private|evidence)(/|$)' -or $name.StartsWith('/') -or $name.Contains('//')){throw 'Unsupported release archive path'}
      $parts=$name.TrimEnd('/').Split('/')
      if($parts.Count -lt 2 -and -not $name.EndsWith('/')){throw 'Release ZIP needs one top-level directory'}
      if($parts.Count -eq 1){continue}
      if(-not $script:zipPrefix){$script:zipPrefix=$parts[0]}
      if($parts[0] -cne $script:zipPrefix){throw 'Release ZIP has multiple roots'}
      if($parts | Where-Object { $_.EndsWith('.') -or $_ -match '^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)' }){throw 'Unsupported Windows archive path'}
      $relative=$parts[1..($parts.Count-1)] -join '/'
      $target=[IO.Path]::GetFullPath((Join-Path $root $relative))
      if(-not $target.StartsWith($root,[StringComparison]::OrdinalIgnoreCase) -or -not $names.Add($target)){throw 'Unsafe or duplicate release archive path'}
      if($name.EndsWith('/')){continue}
      $total+=$entry.Length
      if($total -gt 256MB){throw 'Release expands beyond size limit'}
      $null=[IO.Directory]::CreateDirectory((Split-Path $target))
      [IO.Compression.ZipFileExtensions]::ExtractToFile($entry,$target,$false)
    }
  }finally{$zip.Dispose()}
  exit 0
}
. (Join-Path $PSScriptRoot 'shared-app-server-common.ps1')
$settings=Get-Content -LiteralPath (Join-Path $PSScriptRoot 'private\settings.json') -Raw | ConvertFrom-Json
$prefix=Get-SharedTaskPrefix $settings
$desktop=Get-SharedCurrentDesktop
$closed=$true
try{Assert-SharedDesktopClosed $desktop}catch{$closed=$false}
$bridgePort=if($settings.localPort){[int]$settings.localPort}else{8787}
$port=if($Role -eq 'appserver'){8788}else{$bridgePort}
$listener=@(Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue)
$process=$null
if($listener.Count -eq 1){$process=Get-CimInstance Win32_Process -Filter ('ProcessId = '+[int]$listener[0].OwningProcess)}
if($Action -eq 'inspect'){
  $recorded=$false
  if($Role){
    try{
      $task=Assert-SharedRoleTask $PSScriptRoot $prefix $Role
      $recorded=[string]$task.State -ne 'Disabled'
    }catch{}
  }
  [pscustomobject]@{
    desktopClosed=$closed
    desktopVersion=$desktop.Version
    installLocation=$desktop.InstallLocation
    cli=Get-SharedRuntimeCli $PSScriptRoot $desktop.Version
    codeModePresent=(Test-Path -LiteralPath (Join-Path $desktop.InstallLocation 'app\resources\codex-code-mode-host.exe') -PathType Leaf)
    listener=$listener.Count
    listenerPath=if($process){$process.ExecutablePath}else{$null}
    activeSockets=@(Get-NetTCPConnection -LocalPort $port -State Established -ErrorAction SilentlyContinue).Count
    managedTask=$recorded
  } | ConvertTo-Json -Compress
  exit 0
}
$task=Assert-SharedRoleTask $PSScriptRoot $prefix $Role
if($Action -eq 'stop'){
  Assert-SharedDesktopClosed $desktop
  if($listener.Count){
    $record=Get-Content -LiteralPath (Join-Path $PSScriptRoot ('private\'+$Role+'.child.json')) -Raw | ConvertFrom-Json
    $lock=Get-Content -LiteralPath (Join-Path $PSScriptRoot ('private\'+$Role+'.lock.json')) -Raw | ConvertFrom-Json
    $target=Get-SharedRoleTarget $PSScriptRoot $settings $prefix $Role
    if($listener.Count -ne 1 -or $listener[0].LocalAddress -ne '127.0.0.1' -or -not $process -or -not $target -or
        $process.ProcessId -ne $record.pid -or $process.ParentProcessId -ne $lock.pid -or
        $process.CreationDate.ToUniversalTime() -ne ([datetime]$record.identity.createdAt).ToUniversalTime() -or
        $process.ExecutablePath -ine $record.identity.executable -or $process.CommandLine -cne $record.identity.commandLine){
      throw 'Listener ownership could not be verified'
    }
  }
  try{Stop-SharedOwnedRole $PSScriptRoot $settings $prefix $Role}catch{
    Enable-ScheduledTask -TaskName ($prefix+'-'+$Role) | Out-Null
    Start-ScheduledTask -TaskName ($prefix+'-'+$Role)
    throw
  }
  if(Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue){throw 'Listener did not release its port'}
}else{
  Enable-ScheduledTask -TaskName ($prefix+'-'+$Role) | Out-Null
  Start-ScheduledTask -TaskName ($prefix+'-'+$Role)
}
