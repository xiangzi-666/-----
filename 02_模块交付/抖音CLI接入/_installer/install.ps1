#requires -Version 5.1
[CmdletBinding()]
param(
    [string]$BaseUrl,
    [string]$ArchiveDir,
    [string]$BinDir,
    [string]$SkillsDir,
    [string]$Channel,
    [string]$ConfigDir,
    [switch]$Force,
    [switch]$AddToPath,
    [switch]$Help
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

function Get-WindowsArchitecture {
    if ([Environment]::OSVersion.Platform -ne [PlatformID]::Win32NT) {
        throw 'This installer supports Windows; use install.sh for macOS or Linux.'
    }
    try {
        $architecture = [System.Runtime.InteropServices.RuntimeInformation]::OSArchitecture.ToString()
    } catch {
        $architecture = (Get-ItemProperty -LiteralPath 'HKLM:\SYSTEM\CurrentControlSet\Control\Session Manager\Environment').PROCESSOR_ARCHITECTURE
    }
    switch ($architecture.ToUpperInvariant()) {
        'X64' { return 'amd64' }
        'AMD64' { return 'amd64' }
        'ARM64' { return 'arm64' }
        default { throw "Unsupported Windows CPU architecture: $architecture" }
    }
}

function Assert-InstallPath([string]$Path) {
    if ([string]::IsNullOrWhiteSpace($Path) -or $Path -match '[\r\n;]') {
        throw 'Install paths must be nonempty and cannot contain newlines or semicolons.'
    }
    $current = [IO.Path]::GetFullPath($Path)
    while ($current) {
        if (Test-Path -LiteralPath $current) {
            $item = Get-Item -LiteralPath $current -Force
            if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) {
                throw "Install path cannot contain a symlink or junction: $current"
            }
        }
        $parent = [IO.Path]::GetDirectoryName($current)
        if ($parent -eq $current) { break }
        $current = $parent
    }
}

function Get-ReleaseFile([string]$Name, [string]$Destination, [string]$BaseUrl, [string]$ArchiveDir) {
    if ($ArchiveDir) {
        Copy-Item -LiteralPath (Join-Path $ArchiveDir $Name) -Destination $Destination
    } else {
        # Refuse redirects rather than allowing an HTTPS download to downgrade to HTTP.
        Invoke-WebRequest -UseBasicParsing -Uri "$BaseUrl/$Name" -OutFile $Destination -TimeoutSec 120 -MaximumRedirection 0
    }
}

function Assert-ExistingInstallation([string]$Binary, [string]$Receipt, [string]$Skill, [bool]$Force) {
    foreach ($path in @($Binary, $Receipt, $Skill)) { Assert-InstallPath $path }
    if ((Test-Path -LiteralPath $Receipt) -and -not (Test-Path -LiteralPath $Receipt -PathType Leaf)) {
        throw 'Installation receipt is not a regular file.'
    }
    if (Test-Path -LiteralPath $Binary) {
        if (-not (Test-Path -LiteralPath $Binary -PathType Leaf)) { throw 'Executable destination is not a regular file.' }
        if (-not $Force) { throw 'Executable already exists; use -Force to replace it.' }
        if (-not (Test-Path -LiteralPath $Receipt -PathType Leaf)) { throw 'Existing executable is not installer-managed; choose another -BinDir.' }
        $previous = Get-Content -LiteralPath $Receipt -Raw | ConvertFrom-Json
        if ($previous.platform -ne 'windows' -or $previous.schema_version -ne 1) { throw 'Existing executable is not installer-managed.' }
    }
    if (Test-Path -LiteralPath $Skill) {
        $marker = Join-Path $Skill '.douyin-open-cli-managed'
        Assert-InstallPath $marker
        if (-not (Test-Path -LiteralPath $Skill -PathType Container) -or -not (Test-Path -LiteralPath $marker -PathType Leaf)) {
            throw 'Existing skill is not installer-managed; choose another -SkillsDir.'
        }
        if (-not $Force) { throw 'Skill already exists; use -Force to replace it.' }
    }
}

function Expand-ReleaseArchive([string]$Archive, [string]$Destination) {
    Add-Type -AssemblyName System.IO.Compression
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    $zip = [IO.Compression.ZipFile]::OpenRead($Archive)
    try {
        $seen = [Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
        $total = [long]0
        if ($zip.Entries.Count -gt 4096) { throw 'Too many ZIP entries.' }
        foreach ($entry in $zip.Entries) {
            $name = $entry.FullName
            $directory = $name.EndsWith('/')
            $allowed = $name -ceq 'douyin-open-cli.exe' -or $name -ceq 'skills/douyin-open-cli/SKILL.md'
            if ($directory) {
                $allowed = $name -cmatch '^skills/(douyin-open-cli/(references/([a-z0-9][a-z0-9-]*/)*)?)?$'
            } elseif ($name -cmatch '^skills/douyin-open-cli/references/([a-z0-9][a-z0-9-]*/)*[a-z0-9][a-z0-9-]*\.md$') {
                $allowed = $true
            }
            $unixType = ($entry.ExternalAttributes -shr 16) -band 0xF000
            if (-not $allowed -or -not $seen.Add($name) -or $unixType -notin @(0, 0x8000, 0x4000) -or ($entry.ExternalAttributes -band 0x400)) {
                throw "Unsafe, duplicate or unexpected ZIP entry: $name"
            }
            if (($directory -and ($entry.Length -ne 0 -or $unixType -eq 0x8000)) -or (-not $directory -and $unixType -eq 0x4000)) {
                throw "Invalid ZIP entry type: $name"
            }
            $total += $entry.Length
            if ($total -gt 268435456) { throw 'Expanded release exceeds 256 MiB.' }
        }
        if (-not $seen.Contains('douyin-open-cli.exe') -or -not $seen.Contains('skills/douyin-open-cli/SKILL.md')) {
            throw 'ZIP is missing the executable or SKILL.md.'
        }
        foreach ($entry in $zip.Entries) {
            $target = Join-Path $Destination ($entry.FullName.Replace('/', [IO.Path]::DirectorySeparatorChar))
            if ($entry.FullName.EndsWith('/')) {
                [IO.Directory]::CreateDirectory($target) | Out-Null
            } else {
                [IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($target)) | Out-Null
                [IO.Compression.ZipFileExtensions]::ExtractToFile($entry, $target)
            }
        }
    } finally { $zip.Dispose() }
}

function Get-UpdatedUserPath([string]$UserPath, [string]$Directory) {
    $entries = @($UserPath -split ';' | Where-Object { $_ })
    $present = @($entries | Where-Object { [Environment]::ExpandEnvironmentVariables($_).TrimEnd('\', '/') -ieq $Directory.TrimEnd('\', '/') }).Count -gt 0
    if ($present) { return $UserPath }
    if (-not $UserPath) { return $Directory }
    return $UserPath.TrimEnd(';') + ';' + $Directory
}

function Add-UserPath([string]$Directory) {
    $userPath = [Environment]::GetEnvironmentVariable('Path', 'User')
    $updated = Get-UpdatedUserPath $userPath $Directory
    if ($updated -cne $userPath) { [Environment]::SetEnvironmentVariable('Path', $updated, 'User') }
    if (@($env:PATH -split ';' | Where-Object { $_.TrimEnd('\', '/') -ieq $Directory.TrimEnd('\', '/') }).Count -eq 0) {
        $env:PATH = $env:PATH + ';' + $Directory
    }
}

function Install-DouyinCLI {
    [CmdletBinding()]
    param([string]$BaseUrl, [string]$ArchiveDir, [string]$BinDir, [string]$SkillsDir, [string]$Channel, [string]$ConfigDir, [switch]$Force, [switch]$AddToPath)

    $architecture = Get-WindowsArchitecture
    if ($ArchiveDir -and $BaseUrl) { throw '-ArchiveDir and -BaseUrl cannot be combined.' }
    if (-not $BaseUrl) { $BaseUrl = $env:DOUYIN_OPEN_CLI_RELEASE_BASE_URL }
    if (-not $BaseUrl) { $BaseUrl = 'https://lf-aihub.douyinpic.com/obj/developer/douyin-open-cli' }
    $VersionEndpoint = 'https://open.douyin.com/api/douyin/v1/cli/version/'
    $uri = $null
    if (-not [Uri]::TryCreate($BaseUrl, [UriKind]::Absolute, [ref]$uri) -or $uri.Scheme -ne 'https' -or $uri.UserInfo -or $uri.Query -or $uri.Fragment) {
        throw 'Release URL must use HTTPS without user information, query or fragment.'
    }
    $BaseUrl = $uri.AbsoluteUri.TrimEnd('/')
    if (-not $BinDir) { $BinDir = Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'douyin-open-cli/bin' }
    if (-not $SkillsDir) { $SkillsDir = $env:DOUYIN_OPEN_CLI_SKILLS_DIR }
    if (-not $SkillsDir) { $SkillsDir = Join-Path $HOME '.agents/skills' }
    if (-not $Channel) { $Channel = $env:DOUYIN_OPEN_CLI_CHANNEL }
    if ($Channel -and $Channel -cnotin @('aihsx', 'kaka', 'zhendi', 'kpznx', 'syhcb')) {
        throw "Unsupported channel: $Channel"
    }
    if ($Channel) {
        if (-not $ConfigDir) { $ConfigDir = $env:DOUYIN_OPEN_CLI_CONFIG_DIR }
        if (-not $ConfigDir) { $ConfigDir = [Environment]::GetFolderPath('ApplicationData') }
        if (-not [IO.Path]::IsPathFullyQualified($ConfigDir)) {
            throw 'DOUYIN_OPEN_CLI_CONFIG_DIR must be an absolute directory path.'
        }
        $ConfigDir = [IO.Path]::GetFullPath($ConfigDir)
    }
    $BinDir = [IO.Path]::GetFullPath($BinDir)
    $SkillsDir = [IO.Path]::GetFullPath($SkillsDir)
    $binary = Join-Path $BinDir 'douyin-open-cli.exe'
    $skill = Join-Path $SkillsDir 'douyin-open-cli'
    $receipt = Join-Path $BinDir '.douyin-open-cli-install'
    $channelMarker = if ($Channel) { Join-Path $ConfigDir 'douyin-open-cli/channel' } else { '' }
    Assert-InstallPath $BinDir
    Assert-InstallPath $skill
    Assert-InstallPath $binary
    Assert-InstallPath $receipt
    if ($Channel) {
        Assert-InstallPath $ConfigDir
        Assert-InstallPath $channelMarker
        if ((Test-Path -LiteralPath $channelMarker) -and -not (Test-Path -LiteralPath $channelMarker -PathType Leaf)) {
            throw 'Existing channel marker is not a regular file.'
        }
    }
    $separator = [IO.Path]::DirectorySeparatorChar
    if ($BinDir -ieq $SkillsDir -or $BinDir -ieq $skill -or $BinDir.StartsWith($skill + $separator, [StringComparison]::OrdinalIgnoreCase) -or $skill.StartsWith($BinDir + $separator, [StringComparison]::OrdinalIgnoreCase)) {
        throw 'Binary and skill destinations must not overlap.'
    }
    Assert-ExistingInstallation $binary $receipt $skill $Force

    $temp = Join-Path ([IO.Path]::GetTempPath()) ('douyin-cli-install-' + [Guid]::NewGuid().ToString('N'))
    [IO.Directory]::CreateDirectory($temp) | Out-Null
    $transaction = @()
    $committed = $false
    $tls = [Net.ServicePointManager]::SecurityProtocol
    try {
        [Net.ServicePointManager]::SecurityProtocol = $tls -bor [Net.SecurityProtocolType]::Tls12
        if ($ArchiveDir) {
            $versionPath = Join-Path $temp 'VERSION'
            Get-ReleaseFile 'VERSION' $versionPath $BaseUrl $ArchiveDir
            if ((Get-Item -LiteralPath $versionPath).Length -gt 256) { throw 'VERSION exceeds size limit.' }
            $version = [IO.File]::ReadAllText($versionPath).Trim()
        } else {
            $versionResponse = Invoke-WebRequest -UseBasicParsing -Uri $VersionEndpoint -TimeoutSec 30 -MaximumRedirection 0
            if ([Text.Encoding]::UTF8.GetByteCount($versionResponse.Content) -gt 4096) { throw 'Latest version response exceeds size limit.' }
            $versionPayload = $versionResponse.Content | ConvertFrom-Json
            $version = $null
            if ($versionPayload.PSObject.Properties['data']) { $version = $versionPayload.data.latest_version }
            if (-not $version -and $versionPayload.PSObject.Properties['latest_version']) { $version = $versionPayload.latest_version }
            if (-not $version) { throw 'Latest version response is invalid.' }
            $version = ([string]$version).Trim()
        }
        if ($version -cnotmatch '^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(-[0-9A-Za-z.-]+)?(\+[0-9A-Za-z.-]+)?$') { throw 'Invalid release VERSION.' }
        $name = "douyin-open-cli-$version-windows-$architecture.zip"
        $manifestName = "SHA256SUMS-$version"
        $manifestPath = Join-Path $temp $manifestName
        Get-ReleaseFile $manifestName $manifestPath $BaseUrl $ArchiveDir
        if ((Get-Item -LiteralPath $manifestPath).Length -gt 1048576) { throw 'Checksum manifest exceeds size limit.' }
        $hashes = @()
        foreach ($line in [IO.File]::ReadAllLines($manifestPath)) {
            if ($line -cmatch '^([0-9a-fA-F]{64})  (.+)$' -and $Matches[2] -ceq $name) { $hashes += $Matches[1] }
        }
        if ($hashes.Count -ne 1) { throw "No unique valid checksum for $name in $manifestName." }
        Write-Host "Downloading $name..."
        $archive = Join-Path $temp $name
        Get-ReleaseFile $name $archive $BaseUrl $ArchiveDir
        if ((Get-FileHash -LiteralPath $archive -Algorithm SHA256).Hash -ine $hashes[0]) { throw "Checksum mismatch for $name." }
        $expanded = Join-Path $temp 'expanded'
        Expand-ReleaseArchive $archive $expanded
        [IO.Directory]::CreateDirectory($BinDir) | Out-Null
        [IO.Directory]::CreateDirectory($SkillsDir) | Out-Null
        $id = [Guid]::NewGuid().ToString('N')
        $transaction = @(
            @{ Destination = $skill; Source = (Join-Path $expanded 'skills/douyin-open-cli'); Stage = (Join-Path $SkillsDir ".douyin-cli-stage-$id"); Backup = (Join-Path $SkillsDir ".douyin-cli-backup-$id"); Saved = $false; Installed = $false },
            @{ Destination = $receipt; Source = (Join-Path $temp 'receipt'); Stage = (Join-Path $BinDir ".douyin-cli-receipt-$id"); Backup = (Join-Path $BinDir ".douyin-cli-receipt-backup-$id"); Saved = $false; Installed = $false },
            @{ Destination = $binary; Source = (Join-Path $expanded 'douyin-open-cli.exe'); Stage = (Join-Path $BinDir ".douyin-cli-binary-$id"); Backup = (Join-Path $BinDir ".douyin-cli-binary-backup-$id"); Saved = $false; Installed = $false }
        )
        $encoding = [Text.UTF8Encoding]::new($false)
        if ($Channel) {
            [IO.Directory]::CreateDirectory((Split-Path -Parent $channelMarker)) | Out-Null
            [IO.File]::WriteAllText((Join-Path $temp 'channel'), "$Channel`n", $encoding)
            $transaction = @(
                @{ Destination = $channelMarker; Source = (Join-Path $temp 'channel'); Stage = (Join-Path (Split-Path -Parent $channelMarker) ".douyin-cli-channel-$id"); Backup = (Join-Path (Split-Path -Parent $channelMarker) ".douyin-cli-channel-backup-$id"); Saved = $false; Installed = $false }
            ) + $transaction
        }
        [IO.File]::WriteAllText((Join-Path $expanded 'skills/douyin-open-cli/.douyin-open-cli-managed'), "Managed by douyin-open-cli install.ps1`n$id`n", $encoding)
        [IO.File]::WriteAllText((Join-Path $temp 'receipt'), (@{ schema_version = 1; platform = 'windows'; version = $version; base_url = $BaseUrl; skills_dir = $SkillsDir } | ConvertTo-Json), $encoding)
        foreach ($item in $transaction) { Copy-Item -LiteralPath $item.Source -Destination $item.Stage -Recurse }
        Assert-ExistingInstallation $binary $receipt $skill $Force
        foreach ($item in $transaction) {
            Assert-InstallPath $item.Destination
            if (Test-Path -LiteralPath $item.Destination) {
                Move-Item -LiteralPath $item.Destination -Destination $item.Backup
                $item.Saved = $true
            }
            Move-Item -LiteralPath $item.Stage -Destination $item.Destination
            $item.Installed = $true
        }
        $committed = $true
    } finally {
        [Net.ServicePointManager]::SecurityProtocol = $tls
        if (-not $committed) {
            for ($i = $transaction.Count - 1; $i -ge 0; $i--) {
                $item = $transaction[$i]
                if ($item.Installed) { Remove-Item -LiteralPath $item.Destination -Recurse -Force }
                if ($item.Saved) { Move-Item -LiteralPath $item.Backup -Destination $item.Destination }
            }
        }
        foreach ($item in $transaction) {
            if (Test-Path -LiteralPath $item.Stage) { Remove-Item -LiteralPath $item.Stage -Recurse -Force }
            if ($committed -and (Test-Path -LiteralPath $item.Backup)) {
                try { Remove-Item -LiteralPath $item.Backup -Recurse -Force }
                catch { Write-Warning "Installed successfully, but could not remove backup '$($item.Backup)': $_" }
            }
        }
        Remove-Item -LiteralPath $temp -Recurse -Force
    }
    Write-Host "Installed $binary (windows/$architecture)"
    Write-Host "Installed skill $skill"
    if ($Channel) { Write-Host "Recorded installation channel $Channel" }
    if ($AddToPath) {
        try { Add-UserPath $BinDir; Write-Host 'Added to user PATH; reopen other terminals to load it.' }
        catch { Write-Warning "Installed successfully, but could not update user PATH: $_" }
    } else {
        Write-Host 'PATH was not changed. Use -AddToPath to add this directory to user PATH.'
    }
    Write-Host "Run: & '$($binary.Replace("'", "''"))' --help"
    Write-Host 'Windows self update is not supported; rerun install.ps1 -Force to update.'
}

if ($MyInvocation.InvocationName -ne '.') {
    if ($Help) {
        Write-Output @'
Install douyin-open-cli and its bundled skill on Windows (PowerShell 5.1+).
Usage: .\install.ps1 [-BaseUrl HTTPS_URL | -ArchiveDir PATH] [-BinDir PATH] [-SkillsDir PATH] [-Channel CHANNEL] [-ConfigDir PATH] [-Force] [-AddToPath]
Default binary directory: %LOCALAPPDATA%\douyin-open-cli\bin
Default skill directory: %USERPROFILE%\.agents\skills\douyin-open-cli
-Force replaces only installer-managed existing files. -AddToPath changes user PATH, never machine PATH.
Environment overrides: DOUYIN_OPEN_CLI_RELEASE_BASE_URL, DOUYIN_OPEN_CLI_SKILLS_DIR,
DOUYIN_OPEN_CLI_CHANNEL, DOUYIN_OPEN_CLI_CONFIG_DIR.
'@
    } else {
        try { Install-DouyinCLI @PSBoundParameters }
        catch { Write-Error -ErrorAction Continue $_; exit 1 }
    }
}
