$ErrorActionPreference='Stop'
. (Join-Path $PSScriptRoot 'shared-host-common.ps1')

function Get-SharedFileSha256 {
  param([string]$Path)
  $stream=[IO.File]::OpenRead($Path)
  $algorithm=[Security.Cryptography.SHA256]::Create()
  try{return [BitConverter]::ToString($algorithm.ComputeHash($stream)).Replace('-','')}
  finally{$algorithm.Dispose();$stream.Dispose()}
}
function Get-SharedDesktopExecutable {
  param([string]$InstallLocation)
  $packageRoot=[IO.Path]::GetFullPath($InstallLocation).TrimEnd('\')+'\'
  [xml]$manifest=[IO.File]::ReadAllText((Join-Path $InstallLocation 'AppxManifest.xml'))
  $applications=@($manifest.Package.Applications.Application | Where-Object {$_.Id -ceq 'App'})
  if($applications.Count -ne 1){throw 'Expected exactly one manifest Application Id=App'}
  $relative=[string]$applications[0].Executable
  if(-not $relative -or [IO.Path]::IsPathRooted($relative) -or $relative.Contains(':')){throw 'Invalid Desktop manifest executable'}
  $executable=[IO.Path]::GetFullPath((Join-Path $InstallLocation $relative))
  if(-not $executable.StartsWith($packageRoot,[StringComparison]::OrdinalIgnoreCase) -or [IO.Path]::GetExtension($executable) -ine '.exe' -or -not (Test-Path -LiteralPath $executable -PathType Leaf)){throw 'Desktop manifest executable is missing or outside its package'}
  return $executable
}
function Get-SharedCurrentDesktop {
  $packages=@(Get-AppxPackage -Name OpenAI.Codex)
  if($packages.Count -ne 1){throw 'Expected exactly one current-user Codex Desktop Appx package'}
  $package=$packages[0]
  $cli=Join-Path $package.InstallLocation 'app\resources\codex.exe'
  $desktop=Get-SharedDesktopExecutable $package.InstallLocation
  if([string]$package.Version -notmatch '^\d+\.\d+\.\d+\.\d+$'){throw 'Invalid Desktop Appx version'}
  foreach($file in @($cli,$desktop)){if(-not (Test-Path -LiteralPath $file -PathType Leaf)){throw 'Current Desktop package executable is missing; PATH fallback is forbidden'}}
  return [pscustomobject]@{InstallLocation=$package.InstallLocation;Version=[string]$package.Version;Cli=$cli;DesktopExe=$desktop}
}
function Get-SharedRuntimeCli {
  param([string]$WindowsDirectory,[string]$Version)
  if($Version -cnotmatch '^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+\z'){throw 'Invalid packaged runtime version'}
  return [IO.Path]::GetFullPath((Join-Path $WindowsDirectory ('private\desktop-runtime\'+$Version+'\app\resources\codex.exe')))
}
function Test-SharedOwnerCli {
  param([string]$WindowsDirectory,$Record,[string[]]$LegacyPaths)
  $actual=[string]$Record.identity.executable
  if(-not $actual){return $false}
  if(-not $Record.runtimeVersion){return $actual -in $LegacyPaths}
  $expected=Get-SharedRuntimeCli $WindowsDirectory $Record.runtimeVersion
  return $actual -ieq $expected
}
function Assert-SharedDesktopClosed {
  param($Desktop)
  $names=@('ChatGPT.exe','Codex.exe',[IO.Path]::GetFileName($Desktop.DesktopExe))
  $processes=@(Get-CimInstance Win32_Process -ErrorAction Stop | Where-Object {$_.Name -in $names})
  foreach($process in $processes){
    if(-not $process.ExecutablePath -or $process.ExecutablePath -ieq $Desktop.DesktopExe -or $process.ExecutablePath -match '\\OpenAI\.Codex_[^\\]+\\app\\(?:ChatGPT|Codex)\.exe$'){
      throw 'Close Codex Desktop yourself before continuing; this tool never kills Desktop'
    }
  }
}
function Assert-SharedAppServerPortFree {
  $listener=New-Object System.Net.Sockets.TcpListener([System.Net.IPAddress]::Loopback,8788)
  try{$listener.Start()}catch{throw 'Loopback port 8788 is occupied; its owner will not be killed'}finally{$listener.Stop()}
}
function Assert-SharedCliReady {
  param($Desktop)
  $outputs=@()
  foreach($arguments in @('--version','app-server --help')){
    $start=New-Object System.Diagnostics.ProcessStartInfo
    $start.FileName=$Desktop.Cli;$start.Arguments=$arguments
    $start.UseShellExecute=$false;$start.CreateNoWindow=$true
    $start.RedirectStandardOutput=$true;$start.RedirectStandardError=$true
    $start.EnvironmentVariables.Remove('CODEX_APP_SERVER_WS_URL')
    $start.EnvironmentVariables.Remove('CODEX_APP_SERVER_FORCE_CLI')
    $process=New-Object System.Diagnostics.Process;$process.StartInfo=$start
    try{
      $null=$process.Start();$stdout=$process.StandardOutput.ReadToEndAsync();$stderr=$process.StandardError.ReadToEndAsync()
      if(-not $process.WaitForExit(15000)){$process.Kill();throw 'Read-only current CLI capability probe timed out'}
      if($process.ExitCode -ne 0){throw 'Current Appx CLI capability probe failed'}
      $outputs+=($stdout.GetAwaiter().GetResult()+$stderr.GetAwaiter().GetResult())
    }finally{$process.Dispose()}
  }
  if($outputs[0] -notmatch '^codex-cli\s+\d+\.' -or $outputs[1] -notmatch '--listen'){throw 'Current Appx CLI does not expose app-server --listen'}
  return $outputs[0].Trim()
}
function Write-SharedJson {
  param([string]$Path,$Value)
  $utf8=New-Object System.Text.UTF8Encoding($false)
  $pending=$Path+'.'+[Guid]::NewGuid().ToString('N')+'.pending'
  try{
    [IO.File]::WriteAllText($pending,($Value | ConvertTo-Json -Depth 16)+[Environment]::NewLine,$utf8)
    if(Test-Path -LiteralPath $Path){[IO.File]::Replace($pending,$Path,[NullString]::Value)}else{[IO.File]::Move($pending,$Path)}
  }finally{if(Test-Path -LiteralPath $pending){Remove-Item -LiteralPath $pending}}
}
function Copy-SharedFileAtomic {
  param([string]$Source,[string]$Destination)
  $pending=$Destination+'.'+[Guid]::NewGuid().ToString('N')+'.pending'
  try{[IO.File]::WriteAllBytes($pending,[IO.File]::ReadAllBytes($Source));[IO.File]::Replace($pending,$Destination,[NullString]::Value)}
  finally{if(Test-Path -LiteralPath $pending){Remove-Item -LiteralPath $pending}}
}
function Get-SharedTaskPrefix {
  param($Settings)
  if($Settings.taskPrefix){
    if($Settings.serverId -cnotmatch '^[a-z][a-z0-9-]{0,23}$' -or $Settings.taskPrefix -cne ('CodexRemote-'+$Settings.serverId)){throw 'Invalid task prefix'}
    return $Settings.taskPrefix
  }
  return 'Lee-CodexRemote'
}
function Test-SharedCommand {
  param($Process,[string]$Executable,[string[]]$Arguments)
  if(-not $Process -or $Process.ExecutablePath -ine $Executable){return $false}
  $tokens=@([regex]::Matches([string]$Process.CommandLine,'"([^"]*)"|([^\s"]+)') | ForEach-Object {if($_.Groups[1].Success){$_.Groups[1].Value}else{$_.Groups[2].Value}})
  $expected=@($Executable)+$Arguments
  if($tokens.Count -ne $expected.Count){return $false}
  for($i=0;$i -lt $tokens.Count;$i++){if($tokens[$i].Replace('/','\') -ine $expected[$i].Replace('/','\')){return $false}}
  return $true
}
function Assert-SharedRoleTask {
  param([string]$WindowsDirectory,[string]$Prefix,[string]$Role)
  $task=Get-ScheduledTask -TaskName ($Prefix+'-'+$Role) -ErrorAction SilentlyContinue
  if(-not $task){throw "Required task does not exist: $Prefix-$Role"}
  $identity=[Security.Principal.WindowsIdentity]::GetCurrent()
  $hostExe=Join-Path $env:SystemRoot 'System32\wscript.exe'
  $wrapper=Join-Path $WindowsDirectory 'launch-hidden.vbs'
  $action=@($task.Actions)
  $taskUser=[string]$task.Principal.UserId
  $taskSid=$null
  try {
    $taskSid=if($taskUser -match '^S-\d-'){([Security.Principal.SecurityIdentifier]$taskUser).Value}else{
      ([Security.Principal.NTAccount]$taskUser).Translate([Security.Principal.SecurityIdentifier]).Value
    }
  } catch [System.Security.Principal.IdentityNotMappedException] {}
  if($action.Count -ne 1 -or $taskSid -ne $identity.User.Value -or [string]$task.Principal.LogonType -notin @('Interactive','3') -or [string]$task.Principal.RunLevel -notin @('Limited','0')){throw 'Task principal or action differs from this interactive owner'}
  $command=[pscustomobject]@{ExecutablePath=$action[0].Execute;CommandLine=('"'+$action[0].Execute+'" '+$action[0].Arguments)}
  if(-not (Test-SharedCommand $command $hostExe @('//B','//Nologo',$wrapper,$Role))){throw 'Task launcher differs; refusing to alter or stop it'}
  return $task
}
function Get-SharedRoleTarget {
  param([string]$WindowsDirectory,$Settings,[string]$Prefix,[string]$Role)
  $null=Assert-SharedRoleTask $WindowsDirectory $Prefix $Role
  $lock=Join-Path $WindowsDirectory ('private\'+$Role+'.lock.json')
  $supervisor=Join-Path $WindowsDirectory 'supervisor.mjs'
  $launcher=Join-Path $WindowsDirectory 'launch.ps1'
  $powershell=Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
  $launcherArgs=@('-NoProfile','-NonInteractive','-WindowStyle','Hidden','-ExecutionPolicy','Bypass','-File',$launcher,'-Role',$Role)
  if(-not (Test-Path -LiteralPath $lock)){
    $launchers=@(Get-CimInstance Win32_Process -Filter "Name='powershell.exe'" -ErrorAction Stop | Where-Object {Test-SharedCommand $_ $powershell $launcherArgs})
    if($launchers.Count -gt 1){throw 'Multiple role launchers exist; inspect before stopping'}
    if($launchers.Count -eq 1){return $launchers[0]}
    return $null
  }
  $record=Get-Content -LiteralPath $lock -Raw | ConvertFrom-Json
  if([int]$record.pid -le 0 -or -not $record.identity.createdAt){throw 'Role lock has no verified process identity'}
  $process=Get-CimInstance Win32_Process -Filter ('ProcessId = '+[int]$record.pid) -ErrorAction Stop
  if(-not $process){throw 'Stale role lock; inspect before stopping a retrying launcher'}
  if(-not (Test-SharedCommand $process $Settings.node @($supervisor,$Role)) -or $process.CreationDate.ToUniversalTime() -ne ([datetime]$record.identity.createdAt).ToUniversalTime()){throw 'Role supervisor identity changed; no process will be killed'}
  $parent=Get-CimInstance Win32_Process -Filter ('ProcessId = '+[int]$process.ParentProcessId) -ErrorAction Stop
  if($parent){
    if(-not (Test-SharedCommand $parent $powershell $launcherArgs) -or $parent.CreationDate -gt $process.CreationDate){throw 'Unexpected launcher parent; no process will be killed'}
    return $parent
  }
  return $process
}
function Stop-SharedOwnedRole {
  param([string]$WindowsDirectory,$Settings,[string]$Prefix,[string]$Role,[switch]$Restart)
  $target=Get-SharedRoleTarget $WindowsDirectory $Settings $Prefix $Role
  $name=$Prefix+'-'+$Role
  Disable-ScheduledTask -TaskName $name | Out-Null
  try{
    if($target){
      $current=Get-CimInstance Win32_Process -Filter ('ProcessId = '+[int]$target.ProcessId) -ErrorAction Stop
      if(-not $current -or $current.CreationDate -ne $target.CreationDate -or $current.ExecutablePath -ine $target.ExecutablePath -or $current.CommandLine -cne $target.CommandLine){throw 'Role process changed immediately before termination'}
      & (Join-Path $env:SystemRoot 'System32\taskkill.exe') /PID $target.ProcessId /T /F | Out-Null
      if($LASTEXITCODE -ne 0){throw 'Verified role tree did not terminate'}
    }
    Stop-ScheduledTask -TaskName $name
  }finally{if($Restart){Enable-ScheduledTask -TaskName $name | Out-Null}}
  if($Restart){Start-ScheduledTask -TaskName $name}
}
function Assert-SharedAppServerStopped {
  param([string]$WindowsDirectory,$Settings,[string]$Prefix,$Desktop,$ActivationDesktop)
  $task=Assert-SharedRoleTask $WindowsDirectory $Prefix 'appserver'
  if([string]$task.State -ne 'Disabled'){throw 'Interrupted owner stop requires its exact task to remain disabled'}
  $supervisorRecordPid=0
  foreach($name in @('appserver.lock.json','appserver.child.json')){
    $file=Join-Path $WindowsDirectory ('private\'+$name)
    if(-not (Test-Path -LiteralPath $file)){throw 'Interrupted owner stop has no complete recorded identity; inspect manually'}
    $record=Get-Content -LiteralPath $file -Raw | ConvertFrom-Json
    $recordPid=0;$created=[datetime]::MinValue
    if(-not [int]::TryParse([string]$record.pid,[ref]$recordPid) -or $recordPid -le 0 -or $record.identity.pid -ne $recordPid -or -not [datetime]::TryParse([string]$record.identity.createdAt,[ref]$created) -or -not $record.identity.executable -or -not $record.identity.commandLine){throw 'Interrupted owner stop has an incomplete recorded identity'}
    $identity=[pscustomobject]@{ExecutablePath=$record.identity.executable;CommandLine=$record.identity.commandLine}
    if($name -eq 'appserver.lock.json'){
      if(-not (Test-SharedCommand $identity $Settings.node @((Join-Path $WindowsDirectory 'supervisor.mjs'),'appserver'))){throw 'Interrupted owner supervisor command differs'}
      $supervisorRecordPid=$recordPid
    }elseif($record.supervisorPid -ne $supervisorRecordPid -or $record.identity.parentPid -ne $supervisorRecordPid -or -not (Test-SharedOwnerCli $WindowsDirectory $record @($Desktop.Cli,$ActivationDesktop.Cli)) -or -not (Test-SharedCommand $identity $identity.ExecutablePath @('app-server','--listen','ws://127.0.0.1:8788'))){throw 'Interrupted owner child CLI command or supervisor identity differs'}
    if(Get-CimInstance Win32_Process -Filter ('ProcessId = '+$recordPid) -ErrorAction Stop){throw 'Recorded owner supervisor or child PID is still alive; no process will be killed during recovery'}
  }
  $powershell=Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
  $launcherArgs=@('-NoProfile','-NonInteractive','-WindowStyle','Hidden','-ExecutionPolicy','Bypass','-File',(Join-Path $WindowsDirectory 'launch.ps1'),'-Role','appserver')
  foreach($process in @(Get-CimInstance Win32_Process -ErrorAction Stop)){
    if($process.Name -in @('powershell.exe',[IO.Path]::GetFileName($Settings.node)) -and (-not $process.ExecutablePath -or -not $process.CommandLine)){throw 'A possible owner launcher has unavailable identity; inspect before recovery'}
    if((Test-SharedCommand $process $powershell $launcherArgs) -or (Test-SharedCommand $process $Settings.node @((Join-Path $WindowsDirectory 'supervisor.mjs'),'appserver'))){throw 'An owned appserver launcher or supervisor remains alive'}
  }
  Assert-SharedAppServerPortFree
}
function Register-SharedAppServerTask {
  param([string]$WindowsDirectory,[string]$Prefix)
  $account=[Security.Principal.WindowsIdentity]::GetCurrent().Name
  $hostExe=Join-Path $env:SystemRoot 'System32\wscript.exe'
  if(-not (Test-Path -LiteralPath $hostExe)){throw 'Windows Script Host unavailable'}
  foreach($key in @('HKCU:\Software\Microsoft\Windows Script Host\Settings','HKLM:\Software\Microsoft\Windows Script Host\Settings')){if((Get-ItemProperty -Path $key -Name Enabled -ErrorAction SilentlyContinue).Enabled -eq 0){throw 'Windows Script Host disabled by policy'}}
  $principal=New-ScheduledTaskPrincipal -UserId $account -LogonType Interactive -RunLevel Limited
  $triggers=@((New-ScheduledTaskTrigger -AtLogOn -User $account),(New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(1) -RepetitionInterval (New-TimeSpan -Minutes 1)))
  $options=New-ScheduledTaskSettingsSet -MultipleInstances IgnoreNew -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit ([TimeSpan]::Zero) -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1) -Hidden
  $action=New-ScheduledTaskAction -Execute $hostExe -Argument ('//B //Nologo "'+(Join-Path $WindowsDirectory 'launch-hidden.vbs')+'" appserver') -WorkingDirectory (Split-Path (Split-Path $WindowsDirectory))
  Register-ScheduledTask -TaskName ($Prefix+'-appserver') -Action $action -Trigger $triggers -Principal $principal -Settings $options -Description 'Independent loopback Codex AppServer owner; never stopped by Bridge recovery' | Out-Null
}
function Wait-SharedAppServerOwner {
  param([string]$WindowsDirectory,$Desktop,$ActivationDesktop)
  $recordFile=Join-Path $WindowsDirectory 'private\appserver.child.json'
  $allowedCli=@($Desktop.Cli)
  if($ActivationDesktop -and $ActivationDesktop.Cli -ine $Desktop.Cli){
    $activationCli=[IO.Path]::GetFullPath((Join-Path $ActivationDesktop.InstallLocation 'app\resources\codex.exe'))
    if($activationCli -ine $ActivationDesktop.Cli -or (Split-Path $ActivationDesktop.InstallLocation) -ine (Split-Path $Desktop.InstallLocation) -or (Split-Path $ActivationDesktop.InstallLocation -Leaf) -notlike 'OpenAI.Codex_*'){throw 'Historical activation CLI is outside the original Appx package family'}
    $allowedCli+=$activationCli
  }
  $until=(Get-Date).AddSeconds(30)
  do{
    if(Test-Path -LiteralPath $recordFile){
      try{$record=Get-Content -LiteralPath $recordFile -Raw | ConvertFrom-Json}catch{$record=$null}
      $recordPid=0;$supervisorPid=0;$recordCreated=[datetime]::MinValue
      if(-not $record -or -not [int]::TryParse([string]$record.pid,[ref]$recordPid) -or $recordPid -le 0 -or -not [int]::TryParse([string]$record.supervisorPid,[ref]$supervisorPid) -or $supervisorPid -le 0 -or $record.identity.pid -ne $recordPid -or -not [datetime]::TryParse([string]$record.identity.createdAt,[ref]$recordCreated) -or -not $record.identity.executable -or -not $record.identity.commandLine){Start-Sleep -Milliseconds 300;continue}
      $process=Get-CimInstance Win32_Process -Filter ('ProcessId = '+[int]$record.pid) -ErrorAction Stop
      $listeners=@(Get-NetTCPConnection -LocalAddress 127.0.0.1 -LocalPort 8788 -State Listen -ErrorAction SilentlyContinue)
      if($listeners.Count){
        if(-not $process -or $process.ParentProcessId -ne $supervisorPid -or $process.CreationDate.ToUniversalTime() -ne $recordCreated.ToUniversalTime() -or $process.ExecutablePath -ine $record.identity.executable -or $process.CommandLine -cne $record.identity.commandLine -or -not (Test-SharedOwnerCli $WindowsDirectory $record $allowedCli) -or -not (Test-SharedCommand $process $process.ExecutablePath @('app-server','--listen','ws://127.0.0.1:8788')) -or @($listeners | Where-Object {$_.OwningProcess -ne $process.ProcessId}).Count){throw 'Port 8788 is not owned by the complete recorded current or activation Appx CLI identity'}
        $settings=Get-Content -LiteralPath (Join-Path $WindowsDirectory 'private\settings.json') -Raw | ConvertFrom-Json
        $ownerLock=Get-Content -LiteralPath (Join-Path $WindowsDirectory 'private\appserver.lock.json') -Raw | ConvertFrom-Json
        if($ownerLock.pid -ne $supervisorPid -or -not (Get-SharedRoleTarget $WindowsDirectory $settings (Get-SharedTaskPrefix $settings) 'appserver')){throw 'Port 8788 is not owned by the verified appserver task and launcher tree'}
        if($process.ExecutablePath -ine $Desktop.Cli -and $record.runtimeVersion -ne $Desktop.Version){Write-Warning 'Shared AppServer is running a previous Desktop version. Background maintenance waits for Desktop exit and idle sessions.'}
        return
      }
    }
    Start-Sleep -Milliseconds 300
  }while((Get-Date) -lt $until)
  throw 'Shared AppServer did not become its verified loopback listener; inspect logs before retrying'
}
function Start-SharedDesktop {
  param($Desktop,[string]$CodexHome,[AllowNull()][string]$Endpoint)
  Assert-SharedDesktopClosed $Desktop
  $start=New-Object System.Diagnostics.ProcessStartInfo
  $start.FileName=$Desktop.DesktopExe;$start.WorkingDirectory=Split-Path $Desktop.DesktopExe
  $start.UseShellExecute=$false;$start.CreateNoWindow=$true
  $start.EnvironmentVariables['CODEX_HOME']=$CodexHome
  if($Endpoint){$start.EnvironmentVariables['CODEX_APP_SERVER_WS_URL']=$Endpoint}else{$start.EnvironmentVariables.Remove('CODEX_APP_SERVER_WS_URL')}
  if($Endpoint){$start.EnvironmentVariables.Remove('CODEX_APP_SERVER_FORCE_CLI')}
  $process=[Diagnostics.Process]::Start($start)
  return $process.Id
}
function Get-SharedEnvironmentValue {
  param([string]$Name,[EnvironmentVariableTarget]$Target)
  [Environment]::GetEnvironmentVariable($Name,$Target)
}
function Set-SharedUserWebSocketEnvironment {
  param([AllowNull()][string]$Value)
  if($null -eq $Value -or $Value -eq '') {
    [Environment]::SetEnvironmentVariable('CODEX_APP_SERVER_WS_URL',[NullString]::Value,'User')
  } else {
    [Environment]::SetEnvironmentVariable('CODEX_APP_SERVER_WS_URL',$Value,'User')
  }
}
function Send-SharedEnvironmentChanged {
  if(-not ('CodexRemote.ShellEnvironment' -as [type])) {
    Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
namespace CodexRemote {
  public static class ShellEnvironment {
    [DllImport("user32.dll")] public static extern IntPtr GetShellWindow();
    [DllImport("user32.dll", CharSet=CharSet.Unicode, SetLastError=true)]
    public static extern IntPtr SendMessageTimeout(IntPtr window, uint message,
      UIntPtr wParam, string lParam, uint flags, uint timeout, out UIntPtr result);
  }
}
'@
  }
  $shell=[CodexRemote.ShellEnvironment]::GetShellWindow()
  if($shell -eq [IntPtr]::Zero){return $false}
  $result=[UIntPtr]::Zero
  return ([CodexRemote.ShellEnvironment]::SendMessageTimeout($shell,0x1a,[UIntPtr]::Zero,'Environment',2,1500,[ref]$result) -ne [IntPtr]::Zero)
}
function Assert-SharedOrdinaryLaunchAvailable {
  foreach($scope in @('User','Machine')) {
    if((Get-SharedEnvironmentValue 'CODEX_APP_SERVER_FORCE_CLI' $scope) -eq '1') {
      throw ('CODEX_APP_SERVER_FORCE_CLI=1 in '+$scope+' prevents ordinary shared Desktop launch')
    }
  }
}
function Write-SharedOrdinaryLaunchEnvironment {
  param($Plan,$Journal,[string]$JournalPath,[switch]$Restore)
  $entry=$Journal.userEnvironment
  $target=if($Restore){$Plan.userWsBefore}else{$Plan.url}
  $source=if($Restore){$Plan.url}else{$Plan.userWsBefore}
  $finished=if($Restore){'restored'}else{'written'}
  $pending=if($Restore){'restore-pending'}else{'write-pending'}
  if($entry.phase -eq $finished){return}
  $current=Get-SharedEnvironmentValue 'CODEX_APP_SERVER_WS_URL' User
  if($current -cne $source -and $current -cne $target){throw 'User environment changed outside this migration'}
  if($Restore -and $entry.phase -eq 'reserved' -and $current -ceq $target){return}
  $entry.phase=$pending
  Write-SharedJson $JournalPath $Journal
  if($current -cne $target){Set-SharedUserWebSocketEnvironment $target}
  if((Get-SharedEnvironmentValue 'CODEX_APP_SERVER_WS_URL' User) -cne $target){throw 'Could not verify User environment write'}
  if(-not (Send-SharedEnvironmentChanged)){
    Write-Warning 'Explorer did not confirm the environment notification. Verify the original icon, or use Launch until the next Windows sign-in.'
  }
  $entry.phase=$finished
  Write-SharedJson $JournalPath $Journal
}
function Invoke-SharedAppServerMigration {
  param([string]$WindowsDirectory,[ValidateSet('Prepare','Activate','Rollback','Launch')][string]$Mode='Prepare',[string]$PlanDirectory,[switch]$DryRun,[switch]$DirectControl,[switch]$OrdinaryLaunch)
  $windows=[IO.Path]::GetFullPath($WindowsDirectory)
  $settingsPath=Join-Path $windows 'private\settings.json'
  if(-not (Test-Path -LiteralPath $settingsPath -PathType Leaf)){throw 'Existing private settings are required'}
  $settings=Get-Content -LiteralPath $settingsPath -Raw | ConvertFrom-Json
  $identity=[Security.Principal.WindowsIdentity]::GetCurrent()
  if($identity.User.Value -in @('S-1-5-18','S-1-5-19','S-1-5-20')){throw 'Run as the interactive Codex Desktop user'}
  if(($settings.accountSid -and $settings.accountSid -ne $identity.User.Value) -or ($settings.account -and $settings.account -cne $identity.Name)){throw 'Settings belong to another Windows user'}
  if(-not [IO.Path]::IsPathRooted($settings.codexHome) -or -not (Test-Path -LiteralPath $settings.codexHome -PathType Container)){throw 'Existing user CODEX_HOME is required'}
  $prefix=Get-SharedTaskPrefix $settings
  $desktop=Get-SharedCurrentDesktop
  if($Mode -eq 'Prepare'){
    if($settings.sharedAppServerUrl -or $settings.sharedAppServerOwner){throw 'Shared mode already configured; use its original plan for Launch or Rollback'}
    if(-not $PlanDirectory){$PlanDirectory=Join-Path $windows ('private\shared-app-server-plans\'+(Get-Date -Format yyyyMMdd-HHmmss)+'-'+[Guid]::NewGuid().ToString('N'))}
    $PlanDirectory=[IO.Path]::GetFullPath($PlanDirectory)
    if($OrdinaryLaunch){Assert-SharedOrdinaryLaunchAvailable}
    $plan=[ordered]@{schemaVersion=1;preparedAt=[DateTime]::UtcNow.ToString('o');windowsDirectory=$windows;settingsPath=$settingsPath;settingsBeforeSha256=(Get-SharedFileSha256 $settingsPath);accountSid=$identity.User.Value;taskPrefix=$prefix;url='ws://127.0.0.1:8788';desktop=$desktop;userWsBefore=(Get-SharedEnvironmentValue 'CODEX_APP_SERVER_WS_URL' User);processWsBefore=[Environment]::GetEnvironmentVariable('CODEX_APP_SERVER_WS_URL','Process');codexHome=$settings.codexHome;ordinaryLaunch=[bool]$OrdinaryLaunch}
    $plan['directControl']=[bool]$DirectControl
    if($DryRun){return [pscustomobject]@{mode='Prepare';dryRun=$true;planDirectory=$PlanDirectory;url=$plan.url;directControl=$plan.directControl;ordinaryLaunch=$plan.ordinaryLaunch;changes='None'}}
    if(Test-Path -LiteralPath $PlanDirectory){throw 'Use a new empty plan directory; backups are never overwritten'}
    New-Item -ItemType Directory -Path $PlanDirectory -Force | Out-Null
    Set-SharedHostPrivateAcl -Directory $PlanDirectory
    [IO.File]::WriteAllBytes((Join-Path $PlanDirectory 'settings.before.json'),[IO.File]::ReadAllBytes($settingsPath))
    foreach($role in @('bridge','tunnel','appserver')){if(Get-ScheduledTask -TaskName ($prefix+'-'+$role) -ErrorAction SilentlyContinue){[IO.File]::WriteAllText((Join-Path $PlanDirectory ($role+'.before.xml')),(Export-ScheduledTask -TaskName ($prefix+'-'+$role)))}}
    Write-SharedJson (Join-Path $PlanDirectory 'plan.json') $plan
    $readme=@'
PREPARED ONLY. Current settings, user/system environment, tasks, Desktop and Bridge were not changed.
Activation requires Desktop fully closed by its user, current-user Appx resource CLI with --listen, a free 127.0.0.1:8788 and unchanged settings.
The independent interactive appserver task owns the shared process using the SAME CODEX_HOME. Bridge recovery never owns or kills this process. No SSH, firewall or public port is added.
With ordinaryLaunch enabled in plan.json, activation records the original User environment value and sets CODEX_APP_SERVER_WS_URL for the current Windows user after the owner is ready. Then open Codex from the original icon. Launch is a fallback that sets the address for the started process. Other plans use Launch for subsequent openings. Machine environment is never written.
External AppServer mode may change Desktop tools and runtime environment. An isolated dual-WebSocket probe is not production acceptance. After user-authorized activation, validate actual models, approvals, history and Desktop-specific tools separately. The documented native userVerification/enroll, delete and verify worker requires local stdio/in-process transport; a WebSocket peer requires a device authenticator. This tool does not establish that Desktop supports those flows over external WebSocket.
Activation and rollback preserve all state/submission and prompt-queue ledgers. Rollback restores the exact settings backup and the original User environment value when this plan managed it. It refuses changes made outside the migration.
Commands: shared-app-server.ps1 -Activate -PlanDirectory <this-directory> -DryRun; then explicitly run -Activate without -DryRun. Later use -Launch. To revert, close Desktop yourself and run -Rollback -PlanDirectory <this-directory>.
'@
    [IO.File]::WriteAllText((Join-Path $PlanDirectory 'README.txt'),$readme)
    return [pscustomobject]@{mode='Prepare';planDirectory=$PlanDirectory;ordinaryLaunch=$plan.ordinaryLaunch;changes='Independent plan and backups only; not activated'}
  }
  if(-not $PlanDirectory){throw 'Pass the original -PlanDirectory'}
  $PlanDirectory=[IO.Path]::GetFullPath($PlanDirectory)
  $plan=Get-Content -LiteralPath (Join-Path $PlanDirectory 'plan.json') -Raw | ConvertFrom-Json
  $backup=Join-Path $PlanDirectory 'settings.before.json'
  if($plan.schemaVersion -ne 1 -or $plan.windowsDirectory -ine $windows -or $plan.settingsPath -ine $settingsPath -or $plan.accountSid -ne $identity.User.Value -or $plan.taskPrefix -cne $prefix -or $plan.url -cne 'ws://127.0.0.1:8788' -or (Get-SharedFileSha256 $backup) -cne $plan.settingsBeforeSha256){throw 'Plan identity or backup has changed'}
  Assert-SharedDesktopClosed $desktop
  $cliVersion=if($Mode -eq 'Activate'){Assert-SharedCliReady $desktop}else{$null}
  $journalPath=Join-Path $PlanDirectory 'activation.json'
  $activatedFile=Join-Path $PlanDirectory 'settings.activated.json'
  $journal=$null
  if(Test-Path -LiteralPath $journalPath){
    $journal=Get-Content -LiteralPath $journalPath -Raw | ConvertFrom-Json
    if($journal.schemaVersion -ne 1 -or -not $journal.settingsActivatedSha256 -or -not (Test-Path -LiteralPath $activatedFile) -or (Get-SharedFileSha256 $activatedFile) -cne $journal.settingsActivatedSha256){throw 'Activation journal or exact target settings changed; inspect before recovery'}
  }
  $ordinary=$plan.ordinaryLaunch -eq $true
  $userWs=Get-SharedEnvironmentValue 'CODEX_APP_SERVER_WS_URL' User
  if($ordinary -and $journal){
    $entry=$journal.userEnvironment
    if(-not $entry -or $entry.before -cne $plan.userWsBefore -or $entry.target -cne $plan.url -or $entry.phase -notin @('reserved','write-pending','written','restore-pending','restored')){throw 'Invalid User environment journal'}
    if($userWs -cne $plan.userWsBefore -and $userWs -cne $plan.url){throw 'User environment changed outside this migration'}
    if(($entry.phase -in @('reserved','restored') -and $userWs -cne $plan.userWsBefore) -or ($Mode -ne 'Rollback' -and $entry.phase -eq 'written' -and $userWs -cne $plan.url)){throw 'User environment changed outside the recorded migration phase'}
  }
  $currentHash=Get-SharedFileSha256 $settingsPath
  $isBefore=$currentHash -ceq $plan.settingsBeforeSha256
  $isAfter=$journal -and $currentHash -ceq $journal.settingsActivatedSha256
  if(-not $isBefore -and -not $isAfter){throw 'Settings differ from both exact plan states; refusing to overwrite newer changes'}
  $task=Get-ScheduledTask -TaskName ($prefix+'-appserver') -ErrorAction SilentlyContinue
  if($Mode -eq 'Activate'){
    if($journal -and ($journal.phase -like 'rollback-*' -or $journal.phase -eq 'rolled-back')){throw 'Finish the original rollback, then Prepare a new plan before activating again'}
    if($isBefore -and $journal -and $journal.phase -ne 'settings-commit-pending'){throw 'Settings reverted outside the recorded activation phase; inspect before recovery'}
    if($ordinary){Assert-SharedOrdinaryLaunchAvailable}
    if((!$ordinary -or !$journal) -and $userWs -cne $plan.userWsBefore){throw 'User environment changed since Prepare; inspect before activation'}
    if($task){
      if(-not $isAfter){throw 'The shared task name already exists; it will not be overwritten'}
      $null=Assert-SharedRoleTask $windows $prefix 'appserver';$null=Get-SharedRoleTarget $windows $settings $prefix 'appserver'
    }
    if(-not $task -or [string]$task.State -ne 'Running'){Assert-SharedAppServerPortFree}
    $null=Assert-SharedRoleTask $windows $prefix 'bridge';$null=Get-SharedRoleTarget $windows $settings $prefix 'bridge'
    if($DryRun){return [pscustomobject]@{mode=$Mode;dryRun=$true;url=$plan.url;cliVersion=$cliVersion;changes='None'}}
    if(-not $journal){
      $settings | Add-Member -NotePropertyName sharedAppServerUrl -NotePropertyValue $plan.url -Force
      $settings | Add-Member -NotePropertyName sharedAppServerOwner -NotePropertyValue 'scheduled-task' -Force
      if($plan.directControl -eq $true){$settings | Add-Member -NotePropertyName sharedDirectControl -NotePropertyValue $true -Force}
      Write-SharedJson $activatedFile $settings
      $journal=[ordered]@{schemaVersion=1;phase='settings-commit-pending';settingsActivatedSha256=(Get-SharedFileSha256 $activatedFile);cliVersion=$cliVersion;desktop=$desktop;desktopPid=$null;at=[DateTime]::UtcNow.ToString('o')}
      if($ordinary){$journal['userEnvironment']=[ordered]@{before=$plan.userWsBefore;target=$plan.url;phase='reserved'}}
      Write-SharedJson $journalPath $journal
    }
    if($isBefore){
      if((Get-SharedFileSha256 $settingsPath) -cne $plan.settingsBeforeSha256){throw 'Settings changed immediately before activation commit'}
      Copy-SharedFileAtomic $activatedFile $settingsPath
      $settings=Get-Content -LiteralPath $settingsPath -Raw | ConvertFrom-Json
      $journal.phase='settings-written';Write-SharedJson $journalPath $journal
    }
    if(-not $task){
      $journal.phase='appserver-task-register-pending';Write-SharedJson $journalPath $journal
      Register-SharedAppServerTask $windows $prefix
      $journal.phase='task-registered';Write-SharedJson $journalPath $journal
      Start-ScheduledTask -TaskName ($prefix+'-appserver')
    }elseif([string]$task.State -ne 'Running'){Start-ScheduledTask -TaskName ($prefix+'-appserver')}
    Wait-SharedAppServerOwner $windows $desktop $journal.desktop
    $journal.phase='bridge-restart-pending';Write-SharedJson $journalPath $journal
    Stop-SharedOwnedRole $windows $settings $prefix 'bridge' -Restart
    if($ordinary){
      Assert-SharedDesktopClosed $desktop
      Assert-SharedOrdinaryLaunchAvailable
      Write-SharedOrdinaryLaunchEnvironment $plan $journal $journalPath
      $journal.phase='active-awaiting-manual-acceptance';Write-SharedJson $journalPath $journal
      return [pscustomobject]@{mode=$Mode;ordinaryLaunch=$true;acceptance='Open the original Codex icon and verify its shared connection'}
    }
    $journal.phase='desktop-launch-pending';Write-SharedJson $journalPath $journal
    $journal.desktopPid=Start-SharedDesktop $desktop $settings.codexHome $plan.url
    $journal.phase='active-awaiting-manual-acceptance';Write-SharedJson $journalPath $journal
    return [pscustomobject]@{mode=$Mode;desktopPid=$journal.desktopPid;acceptance='Models, approvals, history and Desktop tools remain unverified'}
  }
  if(-not $journal){throw 'This plan has no activation to recover'}
  if($Mode -eq 'Launch'){
    if(-not $isAfter -or $journal.phase -like 'rollback-*' -or $journal.phase -eq 'rolled-back'){throw 'This plan is not in an active shared configuration'}
    if(-not $task){throw 'The independently owned shared task is missing; use Activate to resume its original activation'}
    $null=Assert-SharedRoleTask $windows $prefix 'appserver';$null=Get-SharedRoleTarget $windows $settings $prefix 'appserver'
    if($DryRun){return [pscustomobject]@{mode=$Mode;dryRun=$true;changes='None'}}
    if([string]$task.State -ne 'Running'){Assert-SharedAppServerPortFree;Start-ScheduledTask -TaskName ($prefix+'-appserver')}
    Wait-SharedAppServerOwner $windows $desktop $journal.desktop
    return [pscustomobject]@{mode=$Mode;desktopPid=(Start-SharedDesktop $desktop $settings.codexHome $plan.url)}
  }
  if($isBefore -and $journal.phase -notlike 'rollback-*' -and $journal.phase -notin @('settings-commit-pending','rolled-back')){throw 'Before settings do not match a recoverable rollback phase'}
  if($isBefore -and $task){throw 'An owner task remains with before settings; inspect before rollback'}
  if($journal.phase -eq 'rolled-back'){return [pscustomobject]@{mode=$Mode;alreadyRolledBack=$true;changes='None'}}
  $ownerAlreadyStopped=$false
  if($task){
    $null=Assert-SharedRoleTask $windows $prefix 'appserver'
    if($journal.phase -in @('rollback-owner-stop-pending','rollback-owner-stopped') -and [string]$task.State -eq 'Disabled'){
      try{$null=Get-SharedRoleTarget $windows $settings $prefix 'appserver'}catch{
        if($_.Exception.Message -notlike 'Stale role lock;*'){throw}
        Assert-SharedAppServerStopped $windows $settings $prefix $desktop $journal.desktop
        $ownerAlreadyStopped=$true
      }
    }else{$null=Get-SharedRoleTarget $windows $settings $prefix 'appserver'}
  }
  $null=Assert-SharedRoleTask $windows $prefix 'bridge';$null=Get-SharedRoleTarget $windows $settings $prefix 'bridge'
  if($DryRun){return [pscustomobject]@{mode=$Mode;dryRun=$true;changes='None'}}
  if($ordinary -and $journal.userEnvironment.phase -notin @('reserved','restored')){
    $journal.phase='rollback-user-environment-pending';Write-SharedJson $journalPath $journal
    Write-SharedOrdinaryLaunchEnvironment $plan $journal $journalPath -Restore
  }
  if($task){
    if(-not $ownerAlreadyStopped){
      $journal.phase='rollback-owner-stop-pending';Write-SharedJson $journalPath $journal
      Stop-SharedOwnedRole $windows $settings $prefix 'appserver'
      Assert-SharedAppServerPortFree
    }
    $journal.phase='rollback-owner-stopped';Write-SharedJson $journalPath $journal
    $null=Assert-SharedRoleTask $windows $prefix 'appserver';Unregister-ScheduledTask -TaskName ($prefix+'-appserver') -Confirm:$false
  }
  if($isAfter){
    $journal.phase='rollback-settings-restore-pending';Write-SharedJson $journalPath $journal
    if((Get-SharedFileSha256 $settingsPath) -cne $journal.settingsActivatedSha256){throw 'Settings changed immediately before rollback commit'}
    Copy-SharedFileAtomic $backup $settingsPath
    $journal.phase='rollback-settings-restored';Write-SharedJson $journalPath $journal
  }
  $original=Get-Content -LiteralPath $settingsPath -Raw | ConvertFrom-Json
  $journal.phase='rollback-bridge-restart-pending';Write-SharedJson $journalPath $journal
  Stop-SharedOwnedRole $windows $original $prefix 'bridge' -Restart
  $journal.phase='rollback-desktop-launch-pending';Write-SharedJson $journalPath $journal
  $desktopPid=Start-SharedDesktop $desktop $original.codexHome $plan.processWsBefore
  $journal.phase='rolled-back';Write-SharedJson $journalPath $journal
  $environmentResult=if($ordinary){'Restored from plan'}else{'Unchanged'}
  return [pscustomobject]@{mode=$Mode;desktopPid=$desktopPid;stateLedgers='Preserved without restore or deletion';userEnvironment=$environmentResult}
}
