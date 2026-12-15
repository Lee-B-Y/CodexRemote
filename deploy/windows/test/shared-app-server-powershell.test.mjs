import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
const windows=fileURLToPath(new URL('..',import.meta.url));
const ps=path.join(process.env.SystemRoot??'C:\\Windows','System32/WindowsPowerShell/v1.0/powershell.exe');
// A PowerShell 7 parent can export its incompatible module path to 5.1.
const classicModules=path.join(path.dirname(ps),'Modules');
const run=script=>spawnSync(ps,['-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(script,'utf16le').toString('base64')],{encoding:'utf8',windowsHide:true,timeout:20000,env:{...process.env,PSModulePath:classicModules}});
const quote=value=>"'"+value.replaceAll("'","''")+"'";

// Real migration/files/journals, with only operating-system side effects replaced.
function ordinaryFixture(t, body) {
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'cmr-ordinary-launch-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 fs.mkdirSync(path.join(root,'private'));
 const settingsPath=path.join(root,'private/settings.json');fs.writeFileSync(settingsPath,JSON.stringify({node:process.execPath,powershell:ps,codexHome:root}));
 const result=run(`$ErrorActionPreference='Stop';$WarningPreference='SilentlyContinue';. ${quote(path.join(windows,'shared-app-server-common.ps1'))}
$script:userWs='ws://before.test:7777';$script:forceUser=$null;$script:forceMachine=$null;$script:writes=0;$script:broadcasts=0;$script:task=$null;$script:ownerReady=$false;$script:closed=$false
$script:planDirectory=${quote(path.join(root,'plan'))};$plan=$script:planDirectory
function Get-SharedEnvironmentValue { param($Name,$Target) if($Name -eq 'CODEX_APP_SERVER_WS_URL'){if($Target -eq 'User'){return $script:userWs};return $null};if($Name -eq 'CODEX_APP_SERVER_FORCE_CLI'){if($Target -eq 'User'){return $script:forceUser};return $script:forceMachine};throw 'Unexpected environment read' }
function Set-SharedUserWebSocketEnvironment { param([AllowNull()][string]$Value)
 $saved=Get-Content -LiteralPath (Join-Path $script:planDirectory 'activation.json') -Raw | ConvertFrom-Json
 if(-not $script:closed){throw 'Environment written before Desktop closed'}
 if($Value -eq 'ws://127.0.0.1:8788'){
  if(-not $script:ownerReady -or $saved.userEnvironment.phase -ne 'write-pending' -or $saved.userEnvironment.before -cne 'ws://before.test:7777'){throw 'Environment changed without verified owner/write-ahead backup'}
 }elseif($saved.userEnvironment.phase -ne 'restore-pending'){throw 'Restore has no write-ahead journal'}
 if($script:fail -eq 'before-write'){throw 'simulated before-write'}
 $script:userWs=$Value;$script:writes++
 if($script:fail -eq 'after-write'){throw 'simulated after-write'}
}
function Send-SharedEnvironmentChanged { $script:broadcasts++;return $true }
function Get-SharedCurrentDesktop { return [pscustomobject]@{InstallLocation=${quote(root)};Version='26.1117.4957.0';Cli='fixture';DesktopExe='fixture'} }
function Assert-SharedCliReady { return 'codex-cli 0.169.1' }
function Assert-SharedAppServerPortFree { }
function Assert-SharedDesktopClosed { if($script:desktopRunning){throw 'Close Codex Desktop yourself'};$script:closed=$true }
function Get-ScheduledTask { param($TaskName) if($TaskName -like '*-appserver'){return $script:task};return $null }
function Assert-SharedRoleTask { return [pscustomobject]@{State='Running'} }
function Get-SharedRoleTarget { return $null }
function Register-SharedAppServerTask { $script:task=[pscustomobject]@{State='Running'} }
function Start-ScheduledTask { }
function Unregister-ScheduledTask { $script:task=$null }
function Wait-SharedAppServerOwner { $script:ownerReady=$true }
function Stop-SharedOwnedRole { }
function Start-SharedDesktop { return 123 }
${body}
[Console]::Write('verified')`);
 assert.equal(result.status,0,result.stderr);assert.equal(result.stdout.trim(),'verified');
 return {root,settingsPath};
}

test('ordinary-launch Prepare persists opt-in without environment changes and refuses FORCE_CLI in either registry scope',{skip:process.platform!=='win32'},t=>{
 ordinaryFixture(t,`
$script:desktopRunning=$true
$fixtureWindows=Split-Path $plan
foreach($scope in @('User','Machine')){
 if($scope -eq 'User'){$script:forceUser='1'}else{$script:forceMachine='1'}
 try{$null=Invoke-SharedAppServerMigration -WindowsDirectory $fixtureWindows -Mode Prepare -PlanDirectory $plan -OrdinaryLaunch;throw 'Conflicting CLI override accepted'}catch{if($_.Exception.Message -notlike '*FORCE_CLI=1*'){throw}}
 $script:forceUser=$null;$script:forceMachine=$null
}
$dry=Invoke-SharedAppServerMigration -WindowsDirectory $fixtureWindows -Mode Prepare -PlanDirectory $plan -OrdinaryLaunch -DryRun
if(-not $dry.ordinaryLaunch -or (Test-Path -LiteralPath $plan)){throw 'Prepare dry-run changed files or lost opt-in'}
$null=Invoke-SharedAppServerMigration -WindowsDirectory $fixtureWindows -Mode Prepare -PlanDirectory $plan -OrdinaryLaunch
$saved=Get-Content -LiteralPath (Join-Path $plan 'plan.json') -Raw | ConvertFrom-Json
if(-not $saved.ordinaryLaunch -or $saved.userWsBefore -cne 'ws://before.test:7777' -or $script:writes -ne 0 -or $script:broadcasts -ne 0){throw 'Prepare changed environment or lost backup'}
`);
});

test('ordinary-launch activation recovers crashes on both sides of its environment write and rollback rejects external edits',{skip:process.platform!=='win32'},t=>{
 ordinaryFixture(t,`
$fixtureWindows=Split-Path $plan
$null=Invoke-SharedAppServerMigration -WindowsDirectory $fixtureWindows -Mode Prepare -PlanDirectory $plan -OrdinaryLaunch
$null=Invoke-SharedAppServerMigration -WindowsDirectory $fixtureWindows -Mode Activate -PlanDirectory $plan -DryRun
if($script:writes -or $script:broadcasts){throw 'Dry-run mutated environment'}
foreach($failure in @('before-write','after-write')){
 $script:fail=$failure
 try{$null=Invoke-SharedAppServerMigration -WindowsDirectory $fixtureWindows -Mode Activate -PlanDirectory $plan;throw 'Missing simulated failure'}catch{if($_.Exception.Message -notlike ('*simulated '+$failure+'*')){throw}}
 $saved=Get-Content -LiteralPath (Join-Path $plan 'activation.json') -Raw | ConvertFrom-Json
 if($saved.userEnvironment.phase -ne 'write-pending'){throw 'Interrupted write lost pending state'}
}
$script:fail=$null
$null=Invoke-SharedAppServerMigration -WindowsDirectory $fixtureWindows -Mode Activate -PlanDirectory $plan
if($script:userWs -cne 'ws://127.0.0.1:8788' -or $script:writes -ne 1 -or $script:broadcasts -ne 1){throw 'Activation recovery duplicated or missed environment write/broadcast'}
$script:userWs='ws://outside.test:9999'
try{$null=Invoke-SharedAppServerMigration -WindowsDirectory $fixtureWindows -Mode Rollback -PlanDirectory $plan;throw 'External edit overwritten'}catch{if($_.Exception.Message -notlike '*environment*changed*'){throw}}
if($script:writes -ne 1 -or -not $script:task){throw 'Conflicting rollback mutated live state'}
$script:userWs='ws://127.0.0.1:8788';$script:fail='after-write'
try{$null=Invoke-SharedAppServerMigration -WindowsDirectory $fixtureWindows -Mode Rollback -PlanDirectory $plan;throw 'Missing simulated restore failure'}catch{if($_.Exception.Message -notlike '*simulated after-write*'){throw}}
$script:fail=$null
$null=Invoke-SharedAppServerMigration -WindowsDirectory $fixtureWindows -Mode Rollback -PlanDirectory $plan
$null=Invoke-SharedAppServerMigration -WindowsDirectory $fixtureWindows -Mode Rollback -PlanDirectory $plan
if($script:userWs -cne 'ws://before.test:7777' -or $script:writes -ne 2 -or $script:broadcasts -ne 2){throw 'Rollback recovery did not restore exactly once'}
$script:userWs='ws://outside.test:9999'
try{$null=Invoke-SharedAppServerMigration -WindowsDirectory $fixtureWindows -Mode Rollback -PlanDirectory $plan;throw 'Completed rollback ignored external edit'}catch{if($_.Exception.Message -notlike '*environment*changed*'){throw}}
`);
});

test('old process-only plans never write or broadcast the User environment',{skip:process.platform!=='win32'},t=>{
 ordinaryFixture(t,`
$fixtureWindows=Split-Path $plan
$null=Invoke-SharedAppServerMigration -WindowsDirectory $fixtureWindows -Mode Prepare -PlanDirectory $plan
$saved=Get-Content -LiteralPath (Join-Path $plan 'plan.json') -Raw | ConvertFrom-Json
$saved.PSObject.Properties.Remove('ordinaryLaunch');Write-SharedJson (Join-Path $plan 'plan.json') $saved
$null=Invoke-SharedAppServerMigration -WindowsDirectory $fixtureWindows -Mode Activate -PlanDirectory $plan
$null=Invoke-SharedAppServerMigration -WindowsDirectory $fixtureWindows -Mode Rollback -PlanDirectory $plan
if($script:userWs -cne 'ws://before.test:7777' -or $script:writes -ne 0 -or $script:broadcasts -ne 0){throw 'Old plan mutated User environment'}
`);
});

test('migration and launcher scripts parse in Windows PowerShell 5.1',{skip:process.platform!=='win32'},()=>{
 const files=['shared-app-server.ps1','shared-app-server-common.ps1','launch.ps1'].map(name=>path.join(windows,name));
 const result=run(`$ErrorActionPreference='Stop';foreach($file in @(${files.map(quote).join(',')})){$tokens=$null;$errors=$null;$null=[System.Management.Automation.Language.Parser]::ParseFile($file,[ref]$tokens,[ref]$errors);if($errors.Count){throw ($errors|Out-String)}};[Console]::Write('parsed')`);
 assert.equal(result.status,0,result.stderr);assert.equal(result.stdout.trim(),'parsed');
});
test('Prepare and activation dry-run cannot mutate settings, environment, tasks or live processes',{skip:process.platform!=='win32'},t=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'cmr-shared-app-plan-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const wd=path.join(root,'deploy/windows');fs.mkdirSync(path.join(wd,'private'),{recursive:true});
 for(const name of ['shared-app-server-common.ps1','shared-host-common.ps1'])fs.copyFileSync(path.join(windows,name),path.join(wd,name));
 const settingsPath=path.join(wd,'private/settings.json');const settings={node:process.execPath,powershell:ps,codexHome:root,token:'TEST_PRIVATE_SENTINEL',fileRoots:[root],publicUrl:'https://qa.invalid'};
 fs.writeFileSync(settingsPath,JSON.stringify(settings));const original=fs.readFileSync(settingsPath);
 const result=run(`$ErrorActionPreference='Stop';. ${quote(path.join(wd,'shared-app-server-common.ps1'))}
$script:mutations=0
function Register-ScheduledTask { $script:mutations++;throw 'Task mutation forbidden in test' }
function Start-ScheduledTask { $script:mutations++;throw 'Task mutation forbidden in test' }
function Disable-ScheduledTask { $script:mutations++;throw 'Task mutation forbidden in test' }
function Unregister-ScheduledTask { $script:mutations++;throw 'Task mutation forbidden in test' }
function Stop-Process { $script:mutations++;throw 'Process mutation forbidden in test' }
function Get-ScheduledTask { return $null }
function Get-SharedCurrentDesktop { return [pscustomobject]@{InstallLocation=${quote(root)};Version='26.1111.9664.0';Cli=${quote(path.join(root,'codex.exe'))};DesktopExe=${quote(path.join(root,'CodexDesktop.exe'))}} }
function Assert-SharedCliReady { return 'codex-cli 0.169.1' }
function Assert-SharedAppServerPortFree { }
function Assert-SharedDesktopClosed { if($script:desktopRunning){throw 'Close Codex Desktop yourself'} }
$envBefore=[Environment]::GetEnvironmentVariable('CODEX_APP_SERVER_WS_URL','User')
$plan=${quote(path.join(root,'plan'))}
$null=Invoke-SharedAppServerMigration -WindowsDirectory ${quote(wd)} -Mode Prepare -PlanDirectory $plan
$script:desktopRunning=$true
try{$null=Invoke-SharedAppServerMigration -WindowsDirectory ${quote(wd)} -Mode Activate -PlanDirectory $plan -DryRun;throw 'Desktop guard did not fail'}catch{if($_.Exception.Message -notlike '*Close Codex Desktop*'){throw}}
$script:desktopRunning=$false
function Assert-SharedRoleTask { return [pscustomobject]@{State='Running'} }
function Get-SharedRoleTarget { return $null }
$dry=Invoke-SharedAppServerMigration -WindowsDirectory ${quote(wd)} -Mode Activate -PlanDirectory $plan -DryRun
if($dry.changes -cne 'None' -or -not $dry.dryRun){throw 'Activation dry-run failed'}
if(Test-Path -LiteralPath (Join-Path $plan 'activation.json')){throw 'Dry-run wrote an activation journal'}
if($script:mutations -ne 0){throw 'Unexpected mutation'}
if([Environment]::GetEnvironmentVariable('CODEX_APP_SERVER_WS_URL','User') -cne $envBefore){throw 'User environment changed'}
[Console]::Write(($script:mutations).ToString())`);
 assert.equal(result.status,0,result.stderr);assert.equal(result.stdout.includes('TEST_PRIVATE_SENTINEL'),false);assert.equal(result.stdout.trim(),'0');
 assert.deepEqual(fs.readFileSync(settingsPath),original);
 assert.deepEqual(fs.readFileSync(path.join(root,'plan/settings.before.json')),original);
 assert.equal(fs.existsSync(path.join(root,'plan/README.txt')),true);
});

test('role stop rejects reused identities and foreign parents before any task mutation',{skip:process.platform!=='win32'},t=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'cmr-shared-app-owner-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 fs.mkdirSync(path.join(root,'private'));
 const result=run(`$ErrorActionPreference='Stop';. ${quote(path.join(windows,'shared-app-server-common.ps1'))}
$script:mutations=0
function Assert-SharedRoleTask { return [pscustomobject]@{State='Running'} }
function Disable-ScheduledTask { $script:mutations++;throw 'Task mutation forbidden in test' }
$settings=[pscustomobject]@{node=${quote(process.execPath)}}
$created=[datetime]'2026-11-20T10:00:00Z'
$supervisor=Join-Path ${quote(root)} 'supervisor.mjs'
$launcher=Join-Path ${quote(root)} 'launch.ps1'
$script:owned=[pscustomobject]@{ProcessId=42;ParentProcessId=7;ExecutablePath=$settings.node;CommandLine=('"'+$settings.node+'" "'+$supervisor+'" bridge');CreationDate=$created}
$script:parent=[pscustomobject]@{ProcessId=7;ParentProcessId=1;ExecutablePath=${quote(ps)};CommandLine=('"'+${quote(ps)}+'" -NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File "'+$launcher+'" -Role bridge');CreationDate=$created.AddSeconds(-1)}
function Get-CimInstance { param($ClassName,$Filter) if($Filter -eq 'ProcessId = 42'){return $script:owned};if($Filter -eq 'ProcessId = 7'){return $script:parent};throw 'Unexpected process query' }
$record=[ordered]@{pid=42;identity=@{createdAt=$created.AddSeconds(-60).ToString('o')}}
Write-SharedJson (Join-Path ${quote(root)} 'private/bridge.lock.json') $record
try{Stop-SharedOwnedRole ${quote(root)} $settings 'QA' 'bridge';throw 'Reused identity accepted'}catch{if($_.Exception.Message -notlike '*identity changed*'){throw}}
$record.identity.createdAt=$created.ToString('o');Write-SharedJson (Join-Path ${quote(root)} 'private/bridge.lock.json') $record
$script:parent.ExecutablePath='C:\foreign.exe'
try{Stop-SharedOwnedRole ${quote(root)} $settings 'QA' 'bridge';throw 'Foreign parent accepted'}catch{if($_.Exception.Message -notlike '*Unexpected launcher parent*'){throw}}
$script:parent.ExecutablePath=${quote(ps)}
$target=Get-SharedRoleTarget ${quote(root)} $settings 'QA' 'bridge'
if($target.ProcessId -ne 7){throw 'Did not select the complete verified launcher tree'}
if($script:mutations -ne 0){throw 'Unexpected task mutation'}
[Console]::Write('verified')`);
 assert.equal(result.status,0,result.stderr);assert.equal(result.stdout.trim(),'verified');
});

test('Desktop uses the manifest App executable and detects an older ChatGPT process',{skip:process.platform!=='win32'},t=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'cmr-shared-app-manifest-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 fs.mkdirSync(path.join(root,'app'));fs.writeFileSync(path.join(root,'app/ChatGPT.exe'),'fixture');fs.writeFileSync(path.join(root,'app/Codex.exe'),'stub');
 fs.writeFileSync(path.join(root,'AppxManifest.xml'),'<Package xmlns="http://schemas.microsoft.com/appx/manifest/foundation/windows10"><Applications><Application Id="App" Executable="app\\ChatGPT.exe" /></Applications></Package>');
 const result=run(`$ErrorActionPreference='Stop';. ${quote(path.join(windows,'shared-app-server-common.ps1'))}
$exe=Get-SharedDesktopExecutable ${quote(root)}
if($exe -ine ${quote(path.join(root,'app/ChatGPT.exe'))}){throw 'Desktop stub selected instead of manifest executable'}
function Get-CimInstance { return [pscustomobject]@{Name='ChatGPT.exe';ExecutablePath='C:\\Program Files\\WindowsApps\\OpenAI.Codex_old\\app\\ChatGPT.exe'} }
try{Assert-SharedDesktopClosed ([pscustomobject]@{DesktopExe=$exe});throw 'Older Desktop was missed'}catch{if($_.Exception.Message -notlike '*Close Codex Desktop*'){throw}}
[Console]::Write('manifest')`);
 assert.equal(result.status,0,result.stderr);assert.equal(result.stdout.trim(),'manifest');
});

test('write-ahead settings hash and rollback phases recover an interrupted migration',{skip:process.platform!=='win32'},t=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'cmr-shared-app-recovery-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 fs.mkdirSync(path.join(root,'private'));
 const settingsPath=path.join(root,'private/settings.json');fs.writeFileSync(settingsPath,JSON.stringify({node:process.execPath,powershell:ps,codexHome:root}));
 const before=fs.readFileSync(settingsPath);
 const result=run(`$ErrorActionPreference='Stop';. ${quote(path.join(windows,'shared-app-server-common.ps1'))}
function Get-SharedCurrentDesktop { return [pscustomobject]@{InstallLocation=${quote(root)};Version='26.1111.9664.0';Cli='fixture';DesktopExe='fixture'} }
function Assert-SharedCliReady { return 'codex-cli 0.169.1' }
function Assert-SharedAppServerPortFree { }
function Assert-SharedDesktopClosed { }
function Get-ScheduledTask { return $null }
function Assert-SharedRoleTask { return [pscustomobject]@{State='Running'} }
function Get-SharedRoleTarget { return $null }
function Register-SharedAppServerTask { throw 'simulated task registration failure' }
function Stop-SharedOwnedRole { if($script:failRestart){throw 'simulated bridge restart failure'} }
function Start-SharedDesktop { return 123 }
$plan=${quote(path.join(root,'plan'))}
$null=Invoke-SharedAppServerMigration -WindowsDirectory ${quote(root)} -Mode Prepare -PlanDirectory $plan
try{$null=Invoke-SharedAppServerMigration -WindowsDirectory ${quote(root)} -Mode Activate -PlanDirectory $plan;throw 'Failure was not simulated'}catch{if($_.Exception.Message -notlike '*simulated task registration*'){throw}}
$journal=Get-Content -LiteralPath (Join-Path $plan 'activation.json') -Raw | ConvertFrom-Json
if(-not $journal.settingsActivatedSha256 -or $journal.settingsActivatedSha256 -cne (Get-SharedFileSha256 (Join-Path $plan 'settings.activated.json'))){throw 'Expected after bytes/hash were not persisted before mutation'}
$journal.phase='rollback-owner-stop-pending';Write-SharedJson (Join-Path $plan 'activation.json') $journal
function Get-ScheduledTask { param($TaskName) if($TaskName -like '*-appserver'){return [pscustomobject]@{State='Disabled'}};return $null }
function Get-SharedRoleTarget { return [pscustomobject]@{ProcessId=7} }
function Assert-SharedAppServerStopped { throw 'A verified live tree must resume the ordinary stop path first' }
$null=Invoke-SharedAppServerMigration -WindowsDirectory ${quote(root)} -Mode Rollback -PlanDirectory $plan -DryRun
function Get-ScheduledTask { return $null }
function Get-SharedRoleTarget { return $null }
$script:failRestart=$true
try{$null=Invoke-SharedAppServerMigration -WindowsDirectory ${quote(root)} -Mode Rollback -PlanDirectory $plan;throw 'Failure was not simulated'}catch{if($_.Exception.Message -notlike '*simulated bridge restart*'){throw}}
$script:failRestart=$false
$recovery=Invoke-SharedAppServerMigration -WindowsDirectory ${quote(root)} -Mode Rollback -PlanDirectory $plan
if($recovery.mode -ne 'Rollback'){throw 'Rollback retry failed'}
$journal=Get-Content -LiteralPath (Join-Path $plan 'activation.json') -Raw | ConvertFrom-Json
if($journal.phase -cne 'rolled-back'){throw 'Rollback phase was not completed'}
[Console]::Write('recovered')`);
 assert.equal(result.status,0,result.stderr);assert.equal(result.stdout.trim(),'recovered');assert.deepEqual(fs.readFileSync(settingsPath),before);
});

test('owner polling tolerates pending records and accepts only an identified activation CLI after an update',{skip:process.platform!=='win32'},t=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'cmr-shared-app-poll-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 fs.mkdirSync(path.join(root,'private'));fs.writeFileSync(path.join(root,'private/settings.json'),JSON.stringify({node:process.execPath}));fs.writeFileSync(path.join(root,'private/appserver.lock.json'),JSON.stringify({pid:10}));
 fs.writeFileSync(path.join(root,'private/appserver.child.json'),'{');
 const result=run(`$ErrorActionPreference='Stop';$WarningPreference='SilentlyContinue';. ${quote(path.join(windows,'shared-app-server-common.ps1'))}
$old='C:\\Program Files\\WindowsApps\\OpenAI.Codex_old\\app\\resources\\codex.exe'
$current=[pscustomobject]@{InstallLocation='C:\\Program Files\\WindowsApps\\OpenAI.Codex_new';Cli='C:\\Program Files\\WindowsApps\\OpenAI.Codex_new\\app\\resources\\codex.exe'}
$previous=[pscustomobject]@{InstallLocation='C:\\Program Files\\WindowsApps\\OpenAI.Codex_old';Cli=$old}
$created=[datetime]'2026-11-20T10:00:00Z'
$script:process=[pscustomobject]@{ProcessId=42;ParentProcessId=10;ExecutablePath=$old;CommandLine=('"'+$old+'" app-server --listen ws://127.0.0.1:8788');CreationDate=$created}
$script:record=[ordered]@{pid=42;supervisorPid=10;identity=@{pid=42;createdAt=$created.ToString('o');executable=$old;commandLine=$script:process.CommandLine}}
$script:sleeps=0;$script:owners=0
function Start-Sleep { $script:sleeps++;if($script:sleeps -eq 1){Write-SharedJson ${quote(path.join(root,'private/appserver.child.json'))} @{pid=42}}else{Write-SharedJson ${quote(path.join(root,'private/appserver.child.json'))} $script:record} }
function Get-CimInstance { return $script:process }
function Get-NetTCPConnection { return [pscustomobject]@{OwningProcess=42} }
function Get-SharedRoleTarget { $script:owners++;return [pscustomobject]@{ProcessId=7} }
Wait-SharedAppServerOwner ${quote(root)} $current $previous
if($script:sleeps -ne 2 -or $script:owners -ne 1){throw 'Pending records or full role ownership were not validated'}
$script:process.ExecutablePath='C:\\foreign.exe'
try{Wait-SharedAppServerOwner ${quote(root)} $current $previous;throw 'Foreign listener accepted'}catch{if($_.Exception.Message -notlike '*not owned*'){throw}}
[Console]::Write('polled')`);
 assert.equal(result.status,0,result.stderr);assert.equal(result.stdout.trim(),'polled');
});

test('owner runtime paths must belong to the recorded version in this installation',{skip:process.platform!=='win32'},()=>{
 const result=run([
   "$ErrorActionPreference='Stop'",
   '. '+quote(path.join(windows,'shared-app-server-common.ps1')),
   "$root='D:\\My kit\\windows'",
   "$record=@{runtimeVersion='26.1212.2500.0';identity=@{executable='D:\\My kit\\windows\\private\\desktop-runtime\\26.1212.2500.0\\app\\resources\\codex.exe'}}",
   "if(-not (Test-SharedOwnerCli $root $record @('legacy'))){throw 'Runtime rejected'}",
   "$record.runtimeVersion='26.1209.5187.0'",
   "if(Test-SharedOwnerCli $root $record @('legacy')){throw 'Cross-version path accepted'}",
   "$record.identity.executable='D:\\foreign\\codex.exe'",
   "if(Test-SharedOwnerCli $root $record @('legacy')){throw 'Foreign runtime accepted'}",
   "$record.runtimeVersion='..\\traversal'",
   "try{Test-SharedOwnerCli $root $record @('legacy');throw 'Invalid version accepted'}catch{if($_.Exception.Message -notlike '*Invalid packaged runtime*'){throw}}",
   "[Console]::Write('verified')"
 ].join('\n'));
 assert.equal(result.status,0,result.stderr);
 assert.equal(result.stdout.trim(),'verified');
});

test('interrupted owner stop resumes only with dead complete identities and no launcher or listener',{skip:process.platform!=='win32'},t=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'cmr-shared-app-stopped-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));fs.mkdirSync(path.join(root,'private'));
 const cli='C:\\Program Files\\WindowsApps\\OpenAI.Codex_old\\app\\resources\\codex.exe';
 for(const [name,pid,exe,args]of [['appserver.lock.json',10,process.execPath,[path.join(root,'supervisor.mjs'),'appserver']],['appserver.child.json',42,cli,['app-server','--listen','ws://127.0.0.1:8788']]])fs.writeFileSync(path.join(root,'private',name),JSON.stringify({pid,supervisorPid:10,identity:{pid,parentPid:10,createdAt:'2026-11-20T10:00:00Z',executable:exe,commandLine:[exe,...args].map(v=>'"'+v+'"').join(' ')}}));
 const result=run(`$ErrorActionPreference='Stop';. ${quote(path.join(windows,'shared-app-server-common.ps1'))}
function Assert-SharedRoleTask { return [pscustomobject]@{State='Disabled'} }
function Get-CimInstance { param($ClassName,$Filter) if($script:orphan -and $Filter -eq 'ProcessId = 42'){return [pscustomobject]@{ProcessId=42}};if($script:launcher -and -not $Filter){return $script:launcher};return $null }
function Assert-SharedAppServerPortFree { if($script:listener){throw 'occupied foreign listener'} }
$settings=[pscustomobject]@{node=${quote(process.execPath)}}
$desktop=[pscustomobject]@{Cli=${quote(cli)}}
Assert-SharedAppServerStopped ${quote(root)} $settings 'QA' $desktop $desktop
$script:orphan=$true
try{Assert-SharedAppServerStopped ${quote(root)} $settings 'QA' $desktop $desktop;throw 'Orphan child accepted'}catch{if($_.Exception.Message -notlike '*still alive*'){throw}}
$script:orphan=$false;$script:listener=$true
try{Assert-SharedAppServerStopped ${quote(root)} $settings 'QA' $desktop $desktop;throw 'Foreign listener accepted'}catch{if($_.Exception.Message -notlike '*foreign listener*'){throw}}
$script:listener=$false
$script:launcher=[pscustomobject]@{Name='powershell.exe';ExecutablePath=${quote(ps)};CommandLine=('"'+${quote(ps)}+'" -NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File "'+${quote(path.join(root,'launch.ps1'))}+'" -Role appserver')}
try{Assert-SharedAppServerStopped ${quote(root)} $settings 'QA' $desktop $desktop;throw 'Owned launcher accepted'}catch{if($_.Exception.Message -notlike '*launcher or supervisor remains alive*'){throw}}
[Console]::Write('stopped')`);
 assert.equal(result.status,0,result.stderr);assert.equal(result.stdout.trim(),'stopped');
});
