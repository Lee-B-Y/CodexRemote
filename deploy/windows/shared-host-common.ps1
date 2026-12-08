$ErrorActionPreference='Stop'
function Get-SharedHostNode {
  $root=Split-Path (Split-Path $PSScriptRoot)
  $node=Join-Path $root 'runtime\node.exe'
  if(-not (Test-Path -LiteralPath $node -PathType Leaf)){
    $command=Get-Command node.exe -ErrorAction SilentlyContinue
    if(-not $command){throw 'Node 24 is missing. Extract the complete Windows host kit, including runtime/node.exe.'}
    $node=$command.Source
  }
  $version=& $node --version
  if($LASTEXITCODE -ne 0 -or $version -notmatch '^v24\.'){throw 'The Windows host kit requires Node 24.'}
  return $node
}
function Get-SharedHostEnvironment {
  param([string]$Node,[string[]]$FileRoots)
  $identity=[System.Security.Principal.WindowsIdentity]::GetCurrent()
  if($identity.User.Value -in @('S-1-5-18','S-1-5-19','S-1-5-20')){throw 'Run as the Windows account that uses Codex Desktop.'}
  $powershell=Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
  $ssh=Join-Path $env:SystemRoot 'System32\OpenSSH\ssh.exe'
  if(-not (Test-Path -LiteralPath $ssh -PathType Leaf)){
    $sshCommand=Get-Command ssh.exe -ErrorAction SilentlyContinue
    if(-not $sshCommand){throw 'Windows OpenSSH Client is unavailable. Install it before preparing this host.'}
    $ssh=$sshCommand.Source
  }
  $keygen=Join-Path (Split-Path $ssh) 'ssh-keygen.exe'
  foreach($executable in @($powershell,$ssh,$keygen)){if(-not (Test-Path -LiteralPath $executable -PathType Leaf)){throw "Required executable is missing: $executable"}}
  # Encode the nested command: Windows PowerShell 5.1 native argument passing
  # otherwise drops the quotes around Stop/Version before the child parses it.
  $packageCommand='$ErrorActionPreference="Stop"; $ProgressPreference="SilentlyContinue"; @(Get-AppxPackage -Name OpenAI.Codex | Select-Object InstallLocation,@{Name="Version";Expression={$_.Version.ToString()}}) | ConvertTo-Json -Compress'
  $packageEncoded=[Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($packageCommand))
  $packageJson=& $powershell -NoProfile -NonInteractive -EncodedCommand $packageEncoded
  if($LASTEXITCODE -ne 0 -or -not $packageJson){throw 'Could not locate Codex Desktop for the current Windows account.'}
  $packages=@($packageJson | ConvertFrom-Json)
  if($packages.Count -ne 1){throw 'Expected exactly one Codex Desktop package for the current Windows account.'}
  $package=$packages[0]
  if([string]$package.Version -notmatch '^\d+\.\d+\.\d+\.\d+\z'){throw 'Desktop package version is missing or invalid.'}
  if($package.Version -ne '26.1111.2228.0'){Write-Warning "Desktop $($package.Version) differs from the verification baseline; runtime IPC protocol and ownership checks remain enabled."}
  $codex=Join-Path $package.InstallLocation 'app\resources\codex.exe'
  if(-not (Test-Path -LiteralPath $codex -PathType Leaf)){throw 'Desktop resource CLI is missing; refusing PATH fallback.'}
  $profile=[Environment]::GetFolderPath('UserProfile')
  if(-not $profile){throw 'Current Windows user profile is unavailable.'}
  $codexHome=if($env:CODEX_HOME){$env:CODEX_HOME}else{Join-Path $profile '.codex'}
  if(-not [IO.Path]::IsPathRooted($codexHome) -or -not (Test-Path -LiteralPath $codexHome -PathType Container)){throw 'CODEX_HOME must be an existing absolute directory for the current Desktop user.'}
  if(-not $FileRoots -or $FileRoots.Count -eq 0){$FileRoots=@($profile)}
  $resolvedRoots=@(foreach($entry in $FileRoots){
    if(-not [IO.Path]::IsPathRooted($entry) -or $entry.Contains(',') -or -not (Test-Path -LiteralPath $entry -PathType Container)){throw "File root must be an existing absolute directory without commas: $entry"}
    (Get-Item -LiteralPath $entry).FullName
  })
  return @{node=$Node;powershell=$powershell;ssh=$ssh;keygen=$keygen;account=$identity.Name;accountSid=$identity.User.Value;codexHome=[IO.Path]::GetFullPath($codexHome);desktopInstallDirectory=$package.InstallLocation;desktopVersion=[string]$package.Version;fileRoots=$resolvedRoots}
}
function Set-SharedHostPrivateAcl {
  param([string]$Directory)
  $item=Get-Item -LiteralPath $Directory -Force
  if(-not $item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)){throw 'Private directory must be a real directory, not a link.'}
  $user=[System.Security.Principal.WindowsIdentity]::GetCurrent().User
  $system=New-Object System.Security.Principal.SecurityIdentifier('S-1-5-18')
  $acl=New-Object System.Security.AccessControl.DirectorySecurity
  $acl.SetOwner($user)
  $acl.SetAccessRuleProtection($true,$false)
  foreach($sid in @($user,$system)){
    $rule=New-Object System.Security.AccessControl.FileSystemAccessRule($sid,'FullControl','ContainerInherit,ObjectInherit','None','Allow')
    $acl.AddAccessRule($rule)
  }
  Set-Acl -LiteralPath $Directory -AclObject $acl
}
function Assert-SharedHostPortFree {
  # Bind the same loopback endpoint as Bridge. Never kill an existing listener.
  $listener=New-Object System.Net.Sockets.TcpListener([System.Net.IPAddress]::Loopback,8787)
  try{$listener.Start()}catch{throw 'Local port 8787 is occupied. Stop or reconfigure its owner before deploying this kit.'}finally{$listener.Stop()}
}
function Invoke-SharedHostEnrollment {
  param([string]$Node,[string]$Action,[hashtable]$InputData)
  $inputJson=$InputData | ConvertTo-Json -Depth 8 -Compress
  # Windows PowerShell 5.1 pipes native stdin as ASCII by default. Use explicit
  # UTF-8 streams so non-ASCII nicknames and Windows profile paths stay intact.
  $start=New-Object System.Diagnostics.ProcessStartInfo
  $start.FileName=$Node
  $start.Arguments='"'+(Join-Path $PSScriptRoot 'shared-host.mjs')+'" '+$Action
  $start.UseShellExecute=$false
  $start.CreateNoWindow=$true
  $start.RedirectStandardInput=$true
  $start.RedirectStandardOutput=$true
  $start.RedirectStandardError=$true
  $utf8=New-Object System.Text.UTF8Encoding($false)
  $start.StandardOutputEncoding=$utf8
  $start.StandardErrorEncoding=$utf8
  $process=New-Object System.Diagnostics.Process
  $process.StartInfo=$start
  try{
    $null=$process.Start()
    $out=$process.StandardOutput.ReadToEndAsync()
    $err=$process.StandardError.ReadToEndAsync()
    $bytes=$utf8.GetBytes($inputJson)
    $process.StandardInput.BaseStream.Write($bytes,0,$bytes.Length)
    $process.StandardInput.Close()
    $process.WaitForExit()
    $result=$out.GetAwaiter().GetResult()
    $failure=$err.GetAwaiter().GetResult()
    if($process.ExitCode -ne 0){throw $failure.Trim()}
    return ($result | ConvertFrom-Json)
  }finally{$process.Dispose()}
}
