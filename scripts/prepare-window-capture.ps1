# Packaging consumes the verified minimal LGPL build produced by ffmpeg.yml.
$ErrorActionPreference = 'Stop'
$outDir = Join-Path $PSScriptRoot '../native/bin'
foreach ($file in @('ffmpeg.exe', 'ffprobe.exe', 'ffmpeg-LICENSE.txt', 'ffmpeg-buildconf.txt', 'ffmpeg-sources.json')) {
  if (-not (Test-Path (Join-Path $outDir $file))) {
    throw "Missing minimal LGPL FFmpeg asset $file. Run scripts/ffmpeg/build.sh in MSYS2 MINGW64, or download the minimal-ffmpeg-windows-x64 CI artifact."
  }
}
python (Join-Path $PSScriptRoot 'ffmpeg/verify.py') $outDir
if ($LASTEXITCODE -ne 0) { throw 'FFmpeg feature/license verification failed' }
