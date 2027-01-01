$ErrorActionPreference = 'Stop'

$RepoRoot = Resolve-Path (Join-Path $PSScriptRoot "..")
$Manifest = Join-Path $RepoRoot "native\arahkan-tls-ffi\Cargo.toml"
$OutDir = Join-Path $RepoRoot "pkg\tls-ffi\vendor\lib"
$BuiltLib = Join-Path $RepoRoot "native\arahkan-tls-ffi\target\release\arahkan_tls_ffi.lib"
$OutLib = Join-Path $OutDir "arahkan_tls_ffi.lib"

$env:AWS_LC_SYS_CMAKE_BUILDER = "0"
$env:AWS_LC_SYS_PREBUILT_NASM = "1"
$env:AWS_LC_SYS_SMALL = "1"

cargo build --manifest-path $Manifest --release --locked
if ($LASTEXITCODE -ne 0) {
    throw "cargo build for arahkan-tls-ffi failed with exit code $LASTEXITCODE"
}

New-Item -ItemType Directory -Force -Path $OutDir | Out-Null
Copy-Item -LiteralPath $BuiltLib -Destination $OutLib -Force
Write-Host "Built $OutLib"
