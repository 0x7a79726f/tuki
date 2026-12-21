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
    if ($release.draft -or $release.prerelease -or $release.tag_name -cnotmatch '\Av[0-9]+\.[0-9]+\.[0-9]+\z') { throw 'No published stable Tuki release.' }
    $Version = $release.tag_name.Substring(1)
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
} finally {
    Remove-Item -Recurse -Force $stage -ErrorAction SilentlyContinue
}

function Test-PathEntry([string]$PathValue, [string]$Directory) {
    $wanted = $Directory.TrimEnd('\')
    foreach ($entry in ($PathValue -split ';')) {
        if ([Environment]::ExpandEnvironmentVariables($entry).TrimEnd('\') -ieq $wanted) { return $true }
    }
    return $false
}

# Add the directory to the user PATH in the registry, as Windows stores it. Reading the
# value unexpanded and keeping its kind preserves entries such as %USERPROFILE%\bin, which
# [Environment]::SetEnvironmentVariable would expand permanently.
function Add-UserPath([string]$Directory) {
    $key = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey('Environment', $true)
    try {
        $current = [string]$key.GetValue('Path', '', [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames)
        if (Test-PathEntry $current $Directory) { return $false }
        $kind = [Microsoft.Win32.RegistryValueKind]::ExpandString
        if ($current) { $kind = $key.GetValueKind('Path') }
        $updated = if ($current) { $current.TrimEnd(';') + ';' + $Directory } else { $Directory }
        $key.SetValue('Path', $updated, $kind)
    } finally { $key.Dispose() }

    # Tell Explorer and other running programs to reload the environment, so that new
    # terminals see the change without signing out.
    if (-not ('Tuki.Environment' -as [type])) {
        Add-Type -Namespace Tuki -Name Environment -MemberDefinition @'
[DllImport("user32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
public static extern IntPtr SendMessageTimeout(IntPtr hWnd, uint Msg, UIntPtr wParam, string lParam, uint fuFlags, uint uTimeout, out UIntPtr lpdwResult);
'@
    }
    $result = [UIntPtr]::Zero
    # HWND_BROADCAST, WM_SETTINGCHANGE, SMTO_ABORTIFHUNG, 5 seconds.
    [Tuki.Environment]::SendMessageTimeout([IntPtr]0xffff, 0x1A, [UIntPtr]::Zero, 'Environment', 2, 5000, [ref]$result) | Out-Null
    return $true
}

$bin = [IO.Path]::GetFullPath($bin)
$windows = [Environment]::OSVersion.Platform -eq [PlatformID]::Win32NT
if (Test-PathEntry $env:Path $bin) {
    # Already available.
} elseif ($env:TUKI_NO_MODIFY_PATH -eq '1' -or $env:CI -eq 'true' -or $env:GITHUB_ACTIONS -eq 'true' -or -not $windows) {
    Write-Host "Add $bin to your PATH to run tuki."
} else {
    try {
        if (Add-UserPath $bin) { Write-Host "Added $bin to your user PATH." }
        $env:Path = $env:Path.TrimEnd(';') + ';' + $bin
        Write-Host 'Tuki is available in this terminal and in new terminals.'
    } catch {
        Write-Host "Tuki is installed. Add $bin to your user PATH manually."
    }
}
