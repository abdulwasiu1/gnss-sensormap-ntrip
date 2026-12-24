$ErrorActionPreference = 'Stop'
Set-Location (Split-Path $PSScriptRoot)
& .\build.ps1
$compiler = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
& $compiler /nologo /codepage:65001 /out:build\Runner.exe /r:System.Web.Extensions.dll /r:System.Windows.Forms.dll /r:build\Companion.exe tests\Runner.cs
if ($LASTEXITCODE) {throw "Test compilation failed"}
& .\build\Runner.exe
if ($LASTEXITCODE) {throw "Companion tests failed"}
node --test tests\quality.test.cjs
if ($LASTEXITCODE) {throw "Dashboard tests failed"}
