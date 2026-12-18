param(
    [Parameter(Mandatory = $true)][string]$MessagesFile,
    [int]$Port = 9333,
    [string]$Tab = '',
    [string]$Browser = '',
    [switch]$DryRun
)

$ErrorActionPreference = 'Stop'

$cli = Join-Path $PSScriptRoot 'boss_cli.mjs'
$nodeArgs = @($cli, 'send-intros', '--messages', $MessagesFile, '--port', "$Port")
if ($Tab) { $nodeArgs += @('--tab', $Tab) }
if ($Browser) { $nodeArgs += @('--browser', $Browser) }
if ($DryRun) { $nodeArgs += '--dry-run' }

& node @nodeArgs
if ($LASTEXITCODE -ne 0) {
    exit $LASTEXITCODE
}
