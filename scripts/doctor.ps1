param(
    [int]$Port = 9333,
    [switch]$Offline
)

$ErrorActionPreference = 'Stop'

$cli = Join-Path $PSScriptRoot 'boss_cli.mjs'
$nodeArgs = @($cli, 'doctor', '--port', "$Port")
if ($Offline) { $nodeArgs += '--offline' }

& node @nodeArgs
if ($LASTEXITCODE -ne 0) {
    exit $LASTEXITCODE
}
