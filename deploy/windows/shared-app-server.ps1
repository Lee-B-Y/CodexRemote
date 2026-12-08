[CmdletBinding(DefaultParameterSetName='Prepare')]
param(
  [Parameter(ParameterSetName='Prepare')][switch]$Prepare,
  [Parameter(ParameterSetName='Prepare')][switch]$DirectControl,
  [Parameter(ParameterSetName='Prepare')][switch]$OrdinaryLaunch,
  [Parameter(Mandatory=$true,ParameterSetName='Activate')][switch]$Activate,
  [Parameter(Mandatory=$true,ParameterSetName='Rollback')][switch]$Rollback,
  [Parameter(Mandatory=$true,ParameterSetName='Launch')][switch]$Launch,
  [string]$PlanDirectory,
  [switch]$DryRun
)
$ErrorActionPreference='Stop'
. (Join-Path $PSScriptRoot 'shared-app-server-common.ps1')
$mode=if($Activate){'Activate'}elseif($Rollback){'Rollback'}elseif($Launch){'Launch'}else{'Prepare'}
Invoke-SharedAppServerMigration -WindowsDirectory $PSScriptRoot -Mode $mode -PlanDirectory $PlanDirectory -DryRun:$DryRun -DirectControl:$DirectControl -OrdinaryLaunch:$OrdinaryLaunch
