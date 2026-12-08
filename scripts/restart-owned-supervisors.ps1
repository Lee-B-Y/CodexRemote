param([ValidateSet('bridge','tunnel')][string[]]$Role=@('bridge','tunnel'),[switch]$InspectOnly)
$ErrorActionPreference='Stop'
$root=Split-Path $PSScriptRoot
$private=Join-Path $root 'deploy\windows\private'
$settings=Get-Content (Join-Path $private 'settings.json') -Raw | ConvertFrom-Json
$supervisor=Join-Path $root 'deploy\windows\supervisor.mjs'
$launcher=Join-Path $root 'deploy\windows\launch.ps1'
$launcherExe=Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
# Resolve every target before any mutation; never use a PID without command validation.
$targets=foreach($selectedRole in $Role){
  $record=Get-Content (Join-Path $private ($selectedRole+'.lock.json')) -Raw | ConvertFrom-Json
  $process=Get-CimInstance Win32_Process -Filter ('ProcessId = '+[int]$record.pid)
  if(-not $process -or $process.ExecutablePath -ine $settings.node -or
     $process.CommandLine -notmatch ([regex]::Escape($supervisor)+'"?\s+'+$selectedRole+'\s*$')){
    throw "Refuse to stop unverified $selectedRole supervisor PID $($record.pid)"
  }
  if(-not $record.identity -or ([datetime]$record.identity.createdAt).ToUniversalTime() -ne $process.CreationDate.ToUniversalTime()){
    throw "Refuse to stop $selectedRole supervisor with a changed creation time"
  }
  $parent=Get-CimInstance Win32_Process -Filter ('ProcessId = '+[int]$process.ParentProcessId)
  if($parent){
    if($parent.ExecutablePath -ine $launcherExe -or
       $parent.CommandLine -notmatch ('-File\s+"'+[regex]::Escape($launcher)+'"\s+-Role\s+'+$selectedRole+'\s*$') -or
       $parent.CreationDate -gt $process.CreationDate){
      throw "Refuse to stop unexpected parent of $selectedRole supervisor"
    }
    $treeRoot=$parent
  }else{$treeRoot=$process}
  [pscustomobject]@{Role=$selectedRole;Pid=$treeRoot.ProcessId;CreatedAt=$treeRoot.CreationDate;Exe=$treeRoot.ExecutablePath;Command=$treeRoot.CommandLine;SupervisorPid=$record.pid;Task='Lee-CodexRemote-'+$selectedRole}
}
if($InspectOnly){$targets|Select-Object Role,Pid,SupervisorPid,Task,Command;exit 0}
foreach($target in $targets){
  # Revalidate identity immediately before a mutation; a recorded PID may be reused.
  $current=Get-CimInstance Win32_Process -Filter ('ProcessId = '+[int]$target.Pid)
  if(-not $current -or $current.CreationDate -ne $target.CreatedAt -or
     $current.ExecutablePath -ine $target.Exe -or $current.CommandLine -cne $target.Command){
    throw "Refuse to stop changed $($target.Role) process tree"
  }
  Disable-ScheduledTask -TaskName $target.Task | Out-Null
  try{
    # Include the retrying PowerShell; stopping only Node leaves it orphaned.
    & "$env:SystemRoot\System32\taskkill.exe" /PID $target.Pid /T /F
    if($LASTEXITCODE -ne 0){throw "Could not terminate verified $($target.Role) tree"}
    Stop-ScheduledTask -TaskName $target.Task
  }finally{Enable-ScheduledTask -TaskName $target.Task | Out-Null}
  Start-ScheduledTask -TaskName $target.Task
}
Get-ScheduledTask -TaskName 'Lee-CodexRemote-*' | Select-Object TaskName,State
