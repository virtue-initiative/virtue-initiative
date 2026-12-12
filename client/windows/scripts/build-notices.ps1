# CLIENT-038: writes the Windows app's third party notices file, which the MSIX
# packages. The file is the Rust part (`just notices windows`) followed by what
# the package ships from NuGet, and the .NET runtime it carries.
#
#   build-notices.ps1 [-RustNotices <file>] [-Out <file>]
#
# The NuGet packages are the ones the app project copies into the package: those
# with runtime or native assets in obj/project.assets.json after a restore, so
# the build-only packages (Microsoft.Windows.SDK.BuildTools and its kin) stay
# out. nuget-license (pinned in .config/dotnet-tools.json) checks each one's
# license against notices/allowed-licenses.json, which holds the same allowlist
# as client/about.toml. A package that declares its license as a file is
# allowed only when notices/file-licenses.json names it. The script fails when
# a license is not allowed, cannot be determined, or has no text in the package.
param(
    [string]$RustNotices = "",
    [string]$Out = ""
)

$ErrorActionPreference = "Stop"

$WindowsRoot = Split-Path -Parent $PSScriptRoot
$ClientRoot = Split-Path -Parent $WindowsRoot
$Project = Join-Path $WindowsRoot "Virtue.WindowsApp\Virtue.WindowsApp.csproj"
$AssetsFile = Join-Path $WindowsRoot "Virtue.WindowsApp\obj\project.assets.json"
if ([string]::IsNullOrWhiteSpace($RustNotices)) {
    $RustNotices = Join-Path $ClientRoot "target-notices\windows\THIRD_PARTY_NOTICES.txt"
}
if ([string]::IsNullOrWhiteSpace($Out)) {
    $Out = Join-Path $WindowsRoot "Virtue.WindowsApp\obj\notices\THIRD_PARTY_NOTICES.txt"
}

$Rule = "=" * 80
$ThinRule = "-" * 80
$Utf8 = New-Object System.Text.UTF8Encoding($false)

if (-not (Test-Path $RustNotices)) {
    throw "Missing $RustNotices. Write it with 'just notices windows' (needs bun and cargo-about)."
}
if (-not (Test-Path $AssetsFile)) {
    throw "Missing $AssetsFile. Run 'dotnet restore' on the app project first."
}

function Read-Text {
    param([string]$Path)
    return [IO.File]::ReadAllText($Path, $Utf8).Replace("`r`n", "`n").TrimEnd() 
}

function Get-FirstMatch {
    param([string]$Directory, [string]$Pattern)
    return Get-ChildItem -LiteralPath $Directory -File |
        Where-Object { $_.Name -match $Pattern } |
        Sort-Object Name |
        Select-Object -First 1
}

$assets = Get-Content $AssetsFile -Raw | ConvertFrom-Json
$packagesRoot = $assets.project.restore.packagesPath
$target = $assets.targets.PSObject.Properties | Where-Object { $_.Name -like "*/win-x64" } | Select-Object -First 1
if (-not $target) {
    throw "$AssetsFile has no win-x64 target."
}

# Packages with files the package copies, and those without.
$shipped = @()
$notShipped = @()
foreach ($entry in $target.Value.PSObject.Properties) {
    if ($entry.Value.type -ne "package") { continue }
    $id, $version = $entry.Name -split "/"
    $assetKinds = @($entry.Value.PSObject.Properties.Name | Where-Object { $_ -in "runtime", "native", "runtimeTargets", "resource", "contentFiles" })
    if ($assetKinds.Count -gt 0) {
        $shipped += [pscustomobject]@{ Id = $id; Version = $version }
    } else {
        $notShipped += $id
    }
}

function Get-PackageDirectory {
    param($Package)
    return Join-Path $packagesRoot ($Package.Id.ToLowerInvariant() + "\" + $Package.Version)
}

function Get-Nuspec {
    param($Package)
    $dir = Get-PackageDirectory $Package
    $file = Get-ChildItem -LiteralPath $dir -Filter *.nuspec | Select-Object -First 1
    if (-not $file) { throw "$($Package.Id) $($Package.Version) has no nuspec in $dir" }
    $xml = New-Object System.Xml.XmlDocument
    $xml.Load($file.FullName)
    return $xml.DocumentElement.metadata
}

# A package that declares its license as a file needs a line in
# notices/file-licenses.json, which says what the file holds.
$policy = Get-Content (Join-Path $WindowsRoot "notices\file-licenses.json") -Raw | ConvertFrom-Json
$overrides = @()
foreach ($package in $shipped) {
    $meta = Get-Nuspec $package
    $declared = $meta.license
    if ($null -ne $declared -and $declared.type -eq "file") {
        $spdx = $null
        foreach ($entry in $policy.PSObject.Properties) {
            if ($package.Id -like $entry.Name) { $spdx = $entry.Value; break }
        }
        if (-not $spdx) {
            throw "$($package.Id) $($package.Version) declares its license as the file '$($declared.'#text')'. Check that file, then add the package to client/windows/notices/file-licenses.json."
        }
        $overrides += [ordered]@{
            Id = $package.Id
            Version = $package.Version
            License = $spdx
            LicenseUrl = "https://www.nuget.org/packages/$($package.Id)/$($package.Version)"
        }
    }
}

$work = Join-Path ([IO.Path]::GetTempPath()) ("virtue-notices-" + [Guid]::NewGuid().ToString("N"))
New-Item -ItemType Directory -Force -Path $work | Out-Null
try {
    ConvertTo-Json -InputObject @($overrides) | Set-Content -Path (Join-Path $work "overrides.json") -Encoding ASCII
    ConvertTo-Json -InputObject @($notShipped) | Set-Content -Path (Join-Path $work "ignored.json") -Encoding ASCII

    Push-Location $WindowsRoot
    try {
        & dotnet tool restore | Out-Null
        if ($LASTEXITCODE -ne 0) { throw "dotnet tool restore failed with exit code $LASTEXITCODE" }
        $json = & dotnet tool run nuget-license -- `
            -i $Project -t `
            -a (Join-Path $WindowsRoot "notices\allowed-licenses.json") `
            -ignore (Join-Path $work "ignored.json") `
            -override (Join-Path $work "overrides.json") `
            -o JsonPretty
        $licenseExit = $LASTEXITCODE
    } finally {
        Pop-Location
    }
    $report = ($json -join "`n") | ConvertFrom-Json
    $errors = @()
    foreach ($row in $report) {
        foreach ($e in @($row.ValidationErrors)) {
            if ($e) { $errors += "$($row.PackageId) $($row.PackageVersion): $($e.Error)" }
        }
    }
    if ($errors.Count -gt 0 -or $licenseExit -ne 0) {
        throw ("nuget-license found packages whose license is not allowed or not known:`n" + ($errors -join "`n"))
    }
    $licenseOf = @{}
    foreach ($row in $report) {
        $licenseOf["$($row.PackageId)/$($row.PackageVersion)"] = $row
    }

    # Each package's license text, from its own files, and the notice files it
    # ships. Packages with the same text share one copy of it.
    $byText = @{}
    $notices = @{}
    foreach ($package in $shipped) {
        $row = $licenseOf["$($package.Id)/$($package.Version)"]
        if (-not $row -or -not $row.License) {
            throw "nuget-license reported no license for $($package.Id) $($package.Version)."
        }
        $meta = Get-Nuspec $package
        $dir = Get-PackageDirectory $package
        $file = $null
        if ($null -ne $meta.license -and $meta.license.type -eq "file") {
            $path = Join-Path $dir $meta.license.'#text'
            if (Test-Path -LiteralPath $path) { $file = Get-Item -LiteralPath $path }
        } else {
            $file = Get-FirstMatch $dir '^(LICENSE|LICENCE|COPYING)(\..*)?$'
        }
        if (-not $file) {
            throw "$($package.Id) $($package.Version) has no license text in its package ($dir)."
        }
        $text = Read-Text $file.FullName
        if ([string]::IsNullOrWhiteSpace($text)) {
            throw "$($package.Id) $($package.Version): $($file.Name) is empty."
        }
        $url = [string]$meta.projectUrl
        $line = "- $($package.Id) $($package.Version)"
        if ($url) { $line += ": $url" }
        $key = "$($row.License)`n$text"
        if (-not $byText.ContainsKey($key)) {
            $byText[$key] = [pscustomobject]@{ License = [string]$row.License; Text = $text; Packages = @() }
        }
        $byText[$key].Packages += $line

        foreach ($extra in (Get-ChildItem -LiteralPath $dir -File | Where-Object { $_.Name -match '^(NOTICE|THIRD[-_ ]?PARTY[-_ ]?NOTICES?)(\..*)?$' })) {
            $extraText = Read-Text $extra.FullName
            if ([string]::IsNullOrWhiteSpace($extraText)) { continue }
            if (-not $notices.ContainsKey($extraText)) {
                $notices[$extraText] = [pscustomobject]@{ Text = $extraText; Packages = @() }
            }
            $notices[$extraText].Packages += "- $($package.Id) $($package.Version)"
        }
    }

    $parts = New-Object System.Collections.Generic.List[string]
    $parts.Add($Rule)
    $parts.Add("NuGet packages ($($shipped.Count))")
    $parts.Add("")
    $parts.Add("Each package is listed under its license, with a link to the project. The Windows")
    $parts.Add("App SDK packages are under Microsoft's own terms, which are given in full.")
    $parts.Add("")
    foreach ($group in ($byText.Values | Sort-Object License, { $_.Packages[0] })) {
        $parts.Add($ThinRule)
        if ($group.License -eq "LicenseRef-Microsoft-Windows-App-SDK") {
            $parts.Add("Microsoft Software License Terms (Windows App SDK)")
        } else {
            $parts.Add($group.License)
        }
        $parts.Add("")
        $parts.Add("Used by:")
        foreach ($p in ($group.Packages | Sort-Object)) { $parts.Add($p) }
        $parts.Add("")
        $parts.Add($group.Text)
        $parts.Add("")
    }

    if ($notices.Count -gt 0) {
        $parts.Add($Rule)
        $parts.Add("Notices shipped with those packages")
        $parts.Add("")
        foreach ($group in ($notices.Values | Sort-Object { $_.Packages[0] })) {
            $parts.Add($ThinRule)
            foreach ($p in ($group.Packages | Sort-Object)) { $parts.Add($p) }
            $parts.Add("")
            $parts.Add($group.Text)
            $parts.Add("")
        }
    }

    # The .NET runtime is self-contained in the package (Virtue.WindowsApp.csproj).
    $runtime = $null
    foreach ($framework in $assets.project.frameworks.PSObject.Properties) {
        foreach ($dep in @($framework.Value.downloadDependencies)) {
            if ($dep.name -eq "Microsoft.NETCore.App.Runtime.win-x64") {
                $runtime = [pscustomobject]@{ Id = $dep.name; Version = ($dep.version -replace '^\[|[,\]].*$', '') }
            }
        }
    }
    if (-not $runtime) {
        throw "$AssetsFile does not list Microsoft.NETCore.App.Runtime.win-x64, the .NET runtime the package carries."
    }
    $runtimeDir = Get-PackageDirectory $runtime
    $runtimeLicense = Get-FirstMatch $runtimeDir '^LICENSE(\..*)?$'
    $runtimeNotices = Get-FirstMatch $runtimeDir '^THIRD-PARTY-NOTICES(\..*)?$'
    if (-not $runtimeLicense -or -not $runtimeNotices) {
        throw "$($runtime.Id) $($runtime.Version) has no LICENSE or THIRD-PARTY-NOTICES in $runtimeDir."
    }
    $parts.Add($Rule)
    $parts.Add(".NET runtime")
    $parts.Add("")
    $parts.Add("The app carries its own copy of the .NET runtime ($($runtime.Id) $($runtime.Version)),")
    $parts.Add("with the Windows SDK projection for .NET (Microsoft.Windows.SDK.NET.dll, WinRT.Runtime.dll)")
    $parts.Add("from the Microsoft.Windows.SDK.NET.Ref package. Source: https://github.com/dotnet/runtime")
    $parts.Add("")
    $parts.Add($ThinRule)
    $parts.Add("MIT")
    $parts.Add("")
    $parts.Add((Read-Text $runtimeLicense.FullName))
    $parts.Add("")
    $parts.Add($ThinRule)
    $parts.Add("Third party notices of the .NET runtime")
    $parts.Add("")
    $parts.Add((Read-Text $runtimeNotices.FullName))
    $parts.Add("")

    # The Store installs the Windows App SDK framework package; the MSIX only
    # names it as a dependency (Package.appxmanifest).
    $parts.Add($Rule)
    $parts.Add("Windows App SDK runtime")
    $parts.Add("")
    $parts.Add("The Windows App SDK runtime (Microsoft.WindowsAppRuntime) is a framework package that")
    $parts.Add("the Microsoft Store installs next to this app. It is not part of this app's package. It")
    $parts.Add("is under the Microsoft Software License Terms given above for the Windows App SDK.")
    $parts.Add("Source and terms: https://github.com/microsoft/WindowsAppSDK")
    $parts.Add("")

    $rust = Read-Text $RustNotices
    $text = $rust + "`n`n" + (($parts -join "`n").TrimEnd()) + "`n"
    New-Item -ItemType Directory -Force -Path (Split-Path -Parent $Out) | Out-Null
    [IO.File]::WriteAllText($Out, $text, $Utf8)
    Write-Host "Wrote $Out ($([int]((Get-Item $Out).Length / 1024)) KB, $($shipped.Count) NuGet packages)"
} finally {
    Remove-Item -Recurse -Force $work -ErrorAction SilentlyContinue
}
