param(
    [string]$Version = $env:TUKI_VERSION,
    [string]$InstallDir = $env:TUKI_INSTALL
)

$ErrorActionPreference = 'Stop'
$repo = 'https://github.com/tukijs/tuki'
if (-not $InstallDir) { $InstallDir = Join-Path $HOME '.tuki' }
if ($env:PROCESSOR_ARCHITECTURE -ne 'AMD64' -and $env:PROCESSOR_ARCHITEW6432 -ne 'AMD64') {
    throw 'No official Tuki release for this Windows architecture.'
}
if (-not $Version) {
    $release = Invoke-RestMethod 'https://api.github.com/repos/tukijs/tuki/releases/latest' -Headers @{ 'User-Agent' = 'Tuki installer' }
    if ($release.draft -or $release.prerelease -or $release.tag_name -notmatch '^v[0-9]+\.[0-9]+\.[0-9]+
}
if ($Version -cnotmatch '\A(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\z') { throw 'Expected version X.Y.Z.' }
$asset = 'tuki-x86_64-pc-windows-msvc.zip'
$base = "$repo/releases/download/v$Version"
$bin = Join-Path $InstallDir 'bin'
New-Item -ItemType Directory -Force -Path $bin | Out-Null
$stage = Join-Path $bin ('.tuki-install-' + [Guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $stage | Out-Null

try {
    $archive = Join-Path $stage $asset
    $manifest = Join-Path $stage 'SHA256SUMS'
    Invoke-WebRequest -Uri "$base/$asset" -OutFile $archive -UseBasicParsing
    Invoke-WebRequest -Uri "$base/SHA256SUMS" -OutFile $manifest -UseBasicParsing
    $lines = @(Get-Content $manifest | Where-Object { $_ -cmatch ('^[a-fA-F0-9]{64}  ' + [regex]::Escape($asset) + '$') })
    if ($lines.Count -ne 1) { throw 'Missing or duplicate release checksum.' }
    $expected = ($lines[0] -split '  ')[0]
    if ((Get-FileHash $archive -Algorithm SHA256).Hash -ine $expected) { throw 'SHA-256 verification failed.' }

    Add-Type -AssemblyName System.IO.Compression.FileSystem
    $zip = [IO.Compression.ZipFile]::OpenRead($archive)
    try {
        $entries = @($zip.Entries | Where-Object { $_.FullName -ceq 'tuki.exe' })
        if ($entries.Count -ne 1) { throw 'Invalid executable archive.' }
        $replacement = Join-Path $stage 'tuki.exe'
        [IO.Compression.ZipFileExtensions]::ExtractToFile($entries[0], $replacement, $false)
    } finally { $zip.Dispose() }
    $actual = & $replacement --version
    if ($LASTEXITCODE -ne 0 -or $actual -cne "tuki $Version") { throw 'Downloaded executable failed the version check.' }
    $destination = Join-Path $bin 'tuki.exe'
    if (Test-Path $destination) {
        [IO.File]::Replace($replacement, $destination, $null)
    } else {
        [IO.File]::Move($replacement, $destination)
    }
    Write-Host "Installed Tuki $Version to $destination"
    if (($env:Path -split ';') -notcontains $bin) { Write-Host "Add $bin to your user PATH." }
} finally {
    Remove-Item -Recurse -Force $stage -ErrorAction SilentlyContinue
}
) { throw 'No published stable Tuki release.' }
    $Version = $release.tag_name.Substring(1)
}
if ($Version -cnotmatch '^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$') { throw 'Expected version X.Y.Z.' }
$asset = 'tuki-x86_64-pc-windows-msvc.zip'
$base = "$repo/releases/download/v$Version"
$bin = Join-Path $InstallDir 'bin'
New-Item -ItemType Directory -Force -Path $bin | Out-Null
$stage = Join-Path $bin ('.tuki-install-' + [Guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $stage | Out-Null

try {
    $archive = Join-Path $stage $asset
    $manifest = Join-Path $stage 'SHA256SUMS'
    Invoke-WebRequest -Uri "$base/$asset" -OutFile $archive -UseBasicParsing
    Invoke-WebRequest -Uri "$base/SHA256SUMS" -OutFile $manifest -UseBasicParsing
    $lines = @(Get-Content $manifest | Where-Object { $_ -cmatch ('^[a-fA-F0-9]{64}  ' + [regex]::Escape($asset) + '$') })
    if ($lines.Count -ne 1) { throw 'Missing or duplicate release checksum.' }
    $expected = ($lines[0] -split '  ')[0]
    if ((Get-FileHash $archive -Algorithm SHA256).Hash -ine $expected) { throw 'SHA-256 verification failed.' }

    Add-Type -AssemblyName System.IO.Compression.FileSystem
    $zip = [IO.Compression.ZipFile]::OpenRead($archive)
    try {
        $entries = @($zip.Entries | Where-Object { $_.FullName -ceq 'tuki.exe' })
        if ($entries.Count -ne 1) { throw 'Invalid executable archive.' }
        $replacement = Join-Path $stage 'tuki.exe'
        [IO.Compression.ZipFileExtensions]::ExtractToFile($entries[0], $replacement, $false)
    } finally { $zip.Dispose() }
    $actual = & $replacement --version
    if ($LASTEXITCODE -ne 0 -or $actual -cne "tuki $Version") { throw 'Downloaded executable failed the version check.' }
    $destination = Join-Path $bin 'tuki.exe'
    if (Test-Path $destination) {
        [IO.File]::Replace($replacement, $destination, $null)
    } else {
        [IO.File]::Move($replacement, $destination)
    }
    Write-Host "Installed Tuki $Version to $destination"
    if (($env:Path -split ';') -notcontains $bin) { Write-Host "Add $bin to your user PATH." }
} finally {
    Remove-Item -Recurse -Force $stage -ErrorAction SilentlyContinue
}
