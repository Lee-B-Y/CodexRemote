$ErrorActionPreference='Stop'
$cmrPrivate=Join-Path $PSScriptRoot 'private'
$cmrSettings=Get-Content -LiteralPath (Join-Path $cmrPrivate 'settings.json') -Raw | ConvertFrom-Json
$cmrMaintenance=Join-Path $cmrPrivate 'maintenance'
$null=[IO.Directory]::CreateDirectory($cmrMaintenance)
$cmrLockPath=Join-Path $cmrMaintenance 'run.lock'
try {$cmrLock=[IO.File]::Open($cmrLockPath,'OpenOrCreate','ReadWrite','None')}catch [IO.IOException]{exit 0}
try{
  $cmrLog=Join-Path $cmrMaintenance 'maintenance.log'
  if((Test-Path -LiteralPath $cmrLog) -and (Get-Item -LiteralPath $cmrLog).Length -gt 1MB){
    Move-Item -LiteralPath $cmrLog -Destination ($cmrLog+'.previous') -Force
  }
  $cmrStarted=(Get-Date).ToUniversalTime().ToString('o')
  $cmrExit=0
  $cmrOut=Join-Path $cmrMaintenance 'out.tmp'
  $cmrErr=Join-Path $cmrMaintenance 'err.tmp'
  $cmrProgram=Join-Path $PSScriptRoot 'maintenance.mjs'
  $cmrProcess=Start-Process -FilePath $cmrSettings.node -ArgumentList ('"'+$cmrProgram+'"') -PassThru -Wait -WindowStyle Hidden -RedirectStandardOutput $cmrOut -RedirectStandardError $cmrErr
  $cmrExit=$cmrProcess.ExitCode
  Add-Content -LiteralPath $cmrLog -Encoding UTF8 -Value "$cmrStarted exit=$cmrExit"
  foreach($cmrOutput in @($cmrOut,$cmrErr)){
    if(Test-Path -LiteralPath $cmrOutput){
      $cmrText=[IO.File]::ReadAllText($cmrOutput).Trim()
      if($cmrText){Add-Content -LiteralPath $cmrLog -Encoding UTF8 -Value $cmrText}
      Remove-Item -LiteralPath $cmrOutput -Force
    }
  }
  exit $cmrExit
}finally{$cmrLock.Dispose()}
