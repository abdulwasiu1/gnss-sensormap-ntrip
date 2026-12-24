param([string]$LocalMirror, [switch]$CreateRepository)

$ErrorActionPreference = 'Stop'
Set-Location -LiteralPath $PSScriptRoot
$repo = 'abdulwasiu1/gnss-sensormap-ntrip'
$remote = "https://github.com/$repo.git"
$version = (Get-Content extension\manifest.json -Raw | ConvertFrom-Json).version

function Read-Git {
    $output = & git @args
    if ($LASTEXITCODE) { throw "Git failed: $args" }
    $output
}

if ((Read-Git branch --show-current) -ne 'main') { throw 'Switch to main first.' }
if (Read-Git status --porcelain) { throw 'Commit or set aside local changes first.' }

if ($LocalMirror) {
    $remote = (Resolve-Path -LiteralPath $LocalMirror).Path
    if ((Read-Git -C $remote rev-parse --is-bare-repository) -ne 'true') {
        throw 'LocalMirror must be an existing bare repository.'
    }
} else {
    $login = gh api user --jq .login
    if ($LASTEXITCODE -or $login -ne 'abdulwasiu1') { throw 'Sign in to GitHub CLI as abdulwasiu1 first.' }
    if ($CreateRepository) {
        gh repo create $repo --public --description 'GNSS SensorMap for Chrome and the Windows NTRIP 2 companion'
        if ($LASTEXITCODE) { throw 'Could not create the repository.' }
    }
    $visibility = gh repo view $repo --json visibility --jq .visibility
    if ($LASTEXITCODE -or $visibility -ne 'PUBLIC') { throw "Expected a public repository at $repo." }
}

& .\tests\test.ps1
python package.py
if ($LASTEXITCODE) { throw 'Packaging failed.' }
$head = Read-Git rev-parse HEAD
if ($LocalMirror) {
    $bundle = Join-Path $PSScriptRoot 'build\main.bundle'
    Read-Git bundle create $bundle main
    Read-Git -C $remote fetch $bundle main:refs/heads/main
    $remoteHead = Read-Git -C $remote rev-parse refs/heads/main
    Read-Git -C $remote fsck --full
    if ($remoteHead -ne $head) { throw 'Local mirror differs from HEAD.' }
    Write-Output "Verified $head"
    return
}

Read-Git push $remote HEAD:refs/heads/main
$remoteHead = Read-Git ls-remote $remote refs/heads/main
if (($remoteHead -split '\s+')[0] -ne $head) { throw 'Remote commit did not match HEAD.' }

$files = @('downloads\GNSS-NTRIP-Companion-Setup.exe', 'downloads\SHA256SUMS.txt',
    "downloads\GNSS-CORS-SensorMap-$version-Unpacked.zip", "downloads\GNSS-CORS-SensorMap-$version-WebStore.zip")
gh release create "v$version" @files --repo $repo --target $head --title "SensorMap $version" --notes-file RELEASE.md
if ($LASTEXITCODE) { throw 'Source pushed, but the release was not created.' }
