param(
    [int]$Limit = 0,
    [int]$Port = 9333,
    [string]$Tab = '',
    [string]$Browser = '',
    [switch]$DryRun,
    [string]$OutputFile = ''
)

$ErrorActionPreference = 'Stop'

$cli = Join-Path $PSScriptRoot 'boss_cli.mjs'
$nodeArgs = @($cli, 'apply', '--port', "$Port")
if ($Limit -gt 0) { $nodeArgs += @('--limit', "$Limit") }
if ($Tab) { $nodeArgs += @('--tab', $Tab) }
if ($Browser) { $nodeArgs += @('--browser', $Browser) }
if ($DryRun) { $nodeArgs += '--dry-run' }
if ($OutputFile) { $nodeArgs += @('--output', $OutputFile) }

& node @nodeArgs
if ($LASTEXITCODE -ne 0) {
    exit $LASTEXITCODE
}
