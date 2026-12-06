# Builds launcher\ClipForge.exe using the C# compiler that ships with Windows.
# No npm, no downloads, no admin rights.

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path)
$src  = Join-Path $root 'launcher\ClipForge.cs'
$out  = Join-Path $root 'ClipForge.exe'

$csc = @(
  "$env:WINDIR\Microsoft.NET\Framework64\v4.0.30319\csc.exe",
  "$env:WINDIR\Microsoft.NET\Framework\v4.0.30319\csc.exe"
) | Where-Object { Test-Path $_ } | Select-Object -First 1

if (-not $csc) {
  Write-Host "C# compiler not found. Windows .NET Framework 4 is required." -ForegroundColor Red
  exit 1
}

Write-Host "Compiling $out ..."
& $csc /nologo /target:winexe /optimize+ /out:"$out" /reference:System.Windows.Forms.dll /reference:System.dll "$src"

if ($LASTEXITCODE -eq 0 -and (Test-Path $out)) {
  Write-Host "Done: $out" -ForegroundColor Green
  Write-Host "Double-click ClipForge.exe to start the app."
} else {
  Write-Host "Build failed (exit $LASTEXITCODE)." -ForegroundColor Red
  exit 1
}
