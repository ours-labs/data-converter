param([switch] $PrivateValidation)
$ErrorActionPreference = 'Stop'
$projectRoot = Split-Path $PSScriptRoot -Parent
$previousTarget = $env:CARGO_TARGET_DIR
try {
  if (!$PrivateValidation) {
    & "$PSScriptRoot/build-public.ps1"
    if ($LASTEXITCODE -ne 0) { throw 'Build failed' }
    $env:CARGO_TARGET_DIR = Join-Path $projectRoot 'local/public-build'
  } else {
    # This bundle is only for a disposable Private installation test.
    $env:CARGO_TARGET_DIR = if ($previousTarget) { [IO.Path]::GetFullPath($previousTarget) } else { Join-Path $projectRoot 'local/private-build' }
    & "$PSScriptRoot/build-windows-cli.ps1" -Offline
    cargo build --manifest-path "$projectRoot/src-tauri/Cargo.toml" --locked --release --offline --features custom-protocol
    if ($LASTEXITCODE -ne 0) { throw 'Desktop build failed' }
  }
  & "$projectRoot/.venv/Scripts/python.exe" "$PSScriptRoot/installer-notices.py"
  if ($LASTEXITCODE -ne 0) { throw 'Notice generation failed' }
  Push-Location $projectRoot
  try {
    $generated = Join-Path $projectRoot 'local/installer-preuse'
    New-Item -Path $generated -ItemType Directory -Force | Out-Null
    $upstream = Join-Path $generated 'upstream-2.12.1.nsi'
    if (!(Test-Path -LiteralPath $upstream)) {
      Invoke-WebRequest 'https://raw.githubusercontent.com/tauri-apps/tauri/tauri-cli-v2.12.1/crates/tauri-bundler/src/bundle/windows/nsis/installer.nsi' -OutFile $upstream
    }
    & "$projectRoot/.venv/Scripts/python.exe" "$PSScriptRoot/prepare-installer-template.py" $upstream "$env:CARGO_TARGET_DIR/release/odc.exe" $generated
    if ($LASTEXITCODE -ne 0) { throw 'Installer acknowledgement template preparation failed' }
    $installerConfig = Get-Content src-tauri/tauri.installer.conf.json -Raw | ConvertFrom-Json -AsHashtable
    $installerConfig.bundle.windows.nsis.template = Join-Path $generated 'installer.nsi'
    Add-Type -AssemblyName System.Drawing
    $source = [Drawing.Image]::FromFile((Join-Path $projectRoot 'ui/ours-labs-logo.png'))
    $sidebar = [Drawing.Bitmap]::new(164, 314, [Drawing.Imaging.PixelFormat]::Format24bppRgb)
    $canvas = [Drawing.Graphics]::FromImage($sidebar)
    try {
      $canvas.Clear([Drawing.Color]::White)
      $canvas.InterpolationMode = [Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
      $scale = [Math]::Min(124 / $source.Width, 124 / $source.Height)
      $w, $h = [int]($scale * $source.Width), [int]($scale * $source.Height)
      $canvas.DrawImage($source, [int]((164 - $w) / 2), [int]((314 - $h) / 2), $w, $h)
      $logo = Join-Path $generated 'sidebar.bmp'
      $sidebar.Save($logo, [Drawing.Imaging.ImageFormat]::Bmp)
    } finally { $canvas.Dispose(); $sidebar.Dispose(); $source.Dispose() }
    $installerConfig.bundle.windows.nsis.sidebarImage = $logo
    if ($PrivateValidation) {
      foreach ($file in @('odc.exe', 'pgcsv.exe')) {
        $installerConfig.bundle.resources.Remove("../local/public-build/release/$file")
        $installerConfig.bundle.resources[(Join-Path $env:CARGO_TARGET_DIR "release/$file")] = $file
      }
    }
    $mergedConfig = Join-Path $generated 'tauri.installer.generated.json'
    $installerConfig | ConvertTo-Json -Depth 12 | Set-Content -LiteralPath $mergedConfig -Encoding utf8NoBOM
    npx tauri bundle --config $mergedConfig --bundles nsis --features custom-protocol --ci
    if ($LASTEXITCODE -ne 0) { throw 'Installer build failed' }
    $version = (Get-Content src-tauri/tauri.conf.json -Raw | ConvertFrom-Json).version
    $built = Get-ChildItem "$env:CARGO_TARGET_DIR/release/bundle/nsis/*_${version}_x64-setup.exe"
    if ($built.Count -ne 1) { throw 'Expected one x64 installer' }
    $folder = if ($PrivateValidation) { 'dist/private-install-validation' } else { 'dist' }
    New-Item -ItemType Directory (Join-Path $projectRoot $folder) -Force | Out-Null
    $target = Join-Path $projectRoot "$folder/OURS-Data-Converter_${version}_x64-setup.exe"
    if ($PrivateValidation -and (Test-Path -LiteralPath $target)) { throw 'Preserve the previous Private validation package' }
    Copy-Item -LiteralPath $built.FullName -Destination $target
    Get-FileHash -Algorithm SHA256 -LiteralPath $target
  } finally { Pop-Location }
} finally { $env:CARGO_TARGET_DIR = $previousTarget }
