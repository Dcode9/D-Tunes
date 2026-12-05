param(
    [string]$Version = "1.5.0.0",
    [string]$ExePath = "src-tauri\target\release\d-tunes.exe",
    [string]$OutDir = "dist-msix",
    [string]$CertPfxPath = "",
    [string]$CertPassword = ""
)

$ErrorActionPreference = "Stop"

$Root = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$FullExe = Join-Path $Root $ExePath
if (-not (Test-Path $FullExe)) {
    throw "Compiled Tauri binary not found at $FullExe. Run 'npm run tauri:build' first."
}

# Locate Windows SDK MakeAppx.exe
$SdkRoots = @(
    "${env:ProgramFiles(x86)}\Windows Kits\10\bin",
    "${env:ProgramFiles}\Windows Kits\10\bin"
)
$MakeAppx = $null
foreach ($r in $SdkRoots) {
    if (Test-Path $r) {
        $found = Get-ChildItem -Path $r -Filter "makeappx.exe" -Recurse -ErrorAction SilentlyContinue |
            Where-Object { $_.FullName -match "\\x64\\" } |
            Sort-Object FullName -Descending |
            Select-Object -First 1
        if ($found) { $MakeAppx = $found.FullName; break }
    }
}
if (-not $MakeAppx) {
    throw "MakeAppx.exe not found. Install the Windows 10/11 SDK."
}

$StageDir = Join-Path $Root "$OutDir\stage"
$AssetsDir = Join-Path $StageDir "Assets"
$OutMsix = Join-Path $Root "$OutDir\D-Tunes-Store.msix"

if (Test-Path $StageDir) { Remove-Item -Recurse -Force $StageDir }
New-Item -ItemType Directory -Force -Path $AssetsDir | Out-Null

# Copy compiled Tauri binary as D-Tunes.exe (matching AppxManifest Executable)
Copy-Item -Path $FullExe -Destination (Join-Path $StageDir "D-Tunes.exe") -Force

# Copy Store tile PNGs from src-tauri/icons
$IconNames = @(
    "StoreLogo.png",
    "Square44x44Logo.png",
    "Square71x71Logo.png",
    "Square150x150Logo.png",
    "Square310x310Logo.png",
    "Wide310x150Logo.png"
)
foreach ($icon in $IconNames) {
    $srcIcon = Join-Path $Root "src-tauri\icons\$icon"
    if (-not (Test-Path $srcIcon)) {
        throw "Missing Store tile icon: $srcIcon"
    }
    Copy-Item -Path $srcIcon -Destination (Join-Path $AssetsDir $icon) -Force
}

# Write AppxManifest.xml with the requested 4-part version (e.g. 1.4.5.0)
$ManifestTemplate = Get-Content -Path (Join-Path $Root "msix\AppxManifest.xml") -Raw
$ManifestXml = $ManifestTemplate -replace 'Version="[^"]+"', "Version=`"$Version`""
Set-Content -Path (Join-Path $StageDir "AppxManifest.xml") -Value $ManifestXml -Encoding UTF8

if (Test-Path $OutMsix) { Remove-Item -Force $OutMsix }

Write-Host "[MSIX] Packing $OutMsix using $MakeAppx ..."
& $MakeAppx pack /d $StageDir /p $OutMsix /o
if ($LASTEXITCODE -ne 0) {
    throw "MakeAppx failed with exit code $LASTEXITCODE"
}

# Optional signing for local sideload testing (Microsoft Partner Center signs Store uploads automatically)
if ($CertPfxPath -and (Test-Path $CertPfxPath)) {
    $SignTool = Join-Path (Split-Path $MakeAppx -Parent) "signtool.exe"
    if (Test-Path $SignTool) {
        Write-Host "[MSIX] Signing package for local sideload testing..."
        & $SignTool sign /fd SHA256 /a /f $CertPfxPath /p $CertPassword $OutMsix
    }
}

Write-Host "[MSIX] Built Microsoft Store package: $OutMsix"
