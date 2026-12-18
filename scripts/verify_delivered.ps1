param(
    [Parameter(Mandatory = $true)][string]$BatchFile,
    [int]$Port = 9333,
    [string]$Tab = '',
    [string]$Browser = '',
    [int]$ScrollPasses = 2
)

$ErrorActionPreference = 'Stop'

$cli = Join-Path $PSScriptRoot 'boss_cli.mjs'
$nodeArgs = @($cli, 'verify', '--batch', $BatchFile, '--port', "$Port", '--scroll-passes', "$ScrollPasses")
if ($Tab) { $nodeArgs += @('--tab', $Tab) }
if ($Browser) { $nodeArgs += @('--browser', $Browser) }

& node @nodeArgs
if ($LASTEXITCODE -ne 0) {
    exit $LASTEXITCODE
}
