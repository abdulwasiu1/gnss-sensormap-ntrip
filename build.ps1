$ErrorActionPreference = "Stop"
Set-Location -LiteralPath $PSScriptRoot
$compiler = Join-Path $env:WINDIR "Microsoft.NET\Framework64\v4.0.30319\csc.exe"
if (!(Test-Path -LiteralPath $compiler)) { throw "Install .NET Framework 4.8 on 64-bit Windows." }

New-Item -ItemType Directory -Path build, downloads -Force | Out-Null
$flags = @('/nologo','/optimize+','/codepage:65001','/target:winexe','/platform:anycpu',
  '/r:System.Web.Extensions.dll','/r:System.Windows.Forms.dll','/r:System.Security.dll','/r:System.Drawing.dll')
$sources = @('companion\Protocol.cs','companion\Archive.cs','companion\Monitor.cs','companion\Bridge.cs','companion\Desktop.cs')
& $compiler @flags /out:build\Companion.exe @sources
if ($LASTEXITCODE) {throw "Companion failed to compile"}
& $compiler @flags /r:Microsoft.CSharp.dll /resource:build\Companion.exe,Companion /out:downloads\GNSS-NTRIP-Companion-Setup.exe companion\Setup.cs
if ($LASTEXITCODE) {throw "Installer failed to compile"}
