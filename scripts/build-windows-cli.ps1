param([switch] $Offline)
$ErrorActionPreference = 'Stop'
$projectRoot = Split-Path $PSScriptRoot -Parent
$target = 'x86_64-pc-windows-msvc'
if (!$env:CARGO_TARGET_DIR) { throw 'CARGO_TARGET_DIR must identify the package build directory' }
$buildRoot = [IO.Path]::GetFullPath($env:CARGO_TARGET_DIR)
$oldEncodedFlags = $env:CARGO_ENCODED_RUSTFLAGS
try {
    # Explicit --target keeps the application CRT setting out of host build tools.
    $flags = @()
    if ($oldEncodedFlags) {
        $flags = $oldEncodedFlags.Split([char]31)
    } elseif ($env:RUSTFLAGS) {
        $flags = $env:RUSTFLAGS -split '\s+' | Where-Object { $_ }
    }
    $env:CARGO_ENCODED_RUSTFLAGS = ($flags + @('-C', 'target-feature=+crt-static')) -join [char]31
    $build = @('build', '--manifest-path', (Join-Path $projectRoot 'Cargo.toml'),
        '--target', $target, '--locked', '--release', '--bins')
    if ($Offline) { $build += '--offline' }
    & cargo @build
    if ($LASTEXITCODE -ne 0) { throw 'Windows CLI build failed' }

    $packageFolder = Join-Path $buildRoot 'release'
    New-Item -ItemType Directory -Path $packageFolder -Force | Out-Null
    foreach ($file in @('odc.exe', 'pgcsv.exe')) {
        Copy-Item -LiteralPath (Join-Path $buildRoot "$target/release/$file") -Destination $packageFolder
    }
} finally {
    $env:CARGO_ENCODED_RUSTFLAGS = $oldEncodedFlags
}
