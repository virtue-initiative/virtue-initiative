# CLIENT-038: checks that each MSIX given packages the third party notices, with
# all the parts of the Windows file. Usage: check-notices.ps1 -Package FILE...
param(
    [Parameter(Mandatory = $true, ValueFromRemainingArguments = $true)]
    [string[]]$Package
)

$ErrorActionPreference = "Stop"
Add-Type -AssemblyName System.IO.Compression.FileSystem

$entryName = "THIRD_PARTY_NOTICES.txt"
$headings = @("Rust crates (", "NuGet packages (", ".NET runtime", "Windows App SDK runtime")

foreach ($path in $Package) {
    if (-not (Test-Path -LiteralPath $path)) {
        throw "$path does not exist."
    }
    $zip = [IO.Compression.ZipFile]::OpenRead((Resolve-Path -LiteralPath $path).Path)
    try {
        $entry = $zip.Entries | Where-Object { $_.FullName -eq $entryName } | Select-Object -First 1
        if (-not $entry) {
            throw "$path has no $entryName."
        }
        $reader = New-Object IO.StreamReader($entry.Open(), (New-Object System.Text.UTF8Encoding($false)))
        try { $text = $reader.ReadToEnd() } finally { $reader.Dispose() }
    } finally {
        $zip.Dispose()
    }
    foreach ($heading in $headings) {
        if (-not $text.Contains($heading)) {
            throw "$entryName in $path has no `"$heading`" section."
        }
    }
    Write-Host "ok: $path packages $entryName"
}
