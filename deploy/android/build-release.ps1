$ErrorActionPreference='Stop'
$root=Split-Path (Split-Path $PSScriptRoot)
$tools=Join-Path (Split-Path $root) 'build-tools'
$signing=Get-Content -LiteralPath (Join-Path $PSScriptRoot 'private\signing.json') -Raw | ConvertFrom-Json
$env:JAVA_HOME='D:\Program_software\compiler\Java\jdk-22'
$env:ANDROID_HOME=Join-Path $tools 'sdk'
$env:ANDROID_SDK_ROOT=$env:ANDROID_HOME
$env:GRADLE_USER_HOME=Join-Path $tools 'gradle'
$env:CMR_KEYSTORE=$signing.keystore
$env:CMR_STORE_PASSWORD=$signing.storePassword
$env:CMR_KEY_ALIAS=$signing.keyAlias
$env:CMR_KEY_PASSWORD=$signing.keyPassword
$env:PATH='D:\Program_software\nodejs;'+(Join-Path $env:JAVA_HOME 'bin')+';'+$env:PATH
$android=Join-Path $root 'apps\mobile\android'
[IO.File]::WriteAllText((Join-Path $android 'local.properties'),('sdk.dir='+$env:ANDROID_HOME.Replace('\','/')+"`n"),[Text.UTF8Encoding]::new($false))
Push-Location $android
try {
  & .\gradlew.bat --no-daemon --max-workers=2 assembleRelease
  if($LASTEXITCODE -ne 0){throw "Gradle failed: $LASTEXITCODE"}
} finally {
  Pop-Location
  Remove-Item Env:CMR_STORE_PASSWORD,Env:CMR_KEY_PASSWORD
}
$artifacts=Join-Path $root 'apps\mobile\artifacts'
New-Item -ItemType Directory -Path $artifacts -Force | Out-Null
$version=[regex]::Match((Get-Content (Join-Path $android 'app\build.gradle') -Raw),'versionName "([^"]+)"').Groups[1].Value
if(-not $version){throw 'Missing Android version name'}
$apk=Join-Path $artifacts ('codexremote-'+$version+'.apk')
Copy-Item -LiteralPath (Join-Path $android 'app\build\outputs\apk\release\app-release.apk') -Destination $apk
Write-Output $apk
