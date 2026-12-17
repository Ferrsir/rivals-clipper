# Only in a disposable Windows build runner. Validates the archive, not the user’s PC.
$ErrorActionPreference = 'Stop'
if ($env:GITHUB_ACTIONS -ne 'true' -or $env:RUNNER_OS -ne 'Windows') { throw 'Run this on the isolated Windows Actions runner.' }
$archives = @(Get-ChildItem -Path release -Filter 'SixStack-Pilot-*.zip' -File)
if ($archives.Count -ne 1) { throw 'Expected exactly one private pilot ZIP.' }
$root = Join-Path $env:RUNNER_TEMP ('sixstack-proof-' + [Guid]::NewGuid().ToString('N'))
$roaming = Join-Path $root 'Roaming'; $local = Join-Path $root 'Local'; $appDir = Join-Path $root 'Extracted'
$old = Join-Path $root 'StableLibrary'; $stableProfile = Join-Path $roaming 'Rivals Clipper'
foreach ($dir in @($appDir,$local,$old,$stableProfile)){New-Item -Type Directory -Force -Path $dir | Out-Null}
Set-Content -LiteralPath (Join-Path $stableProfile 'library-root.txt') $old -NoNewline
Set-Content -LiteralPath (Join-Path $old 'keep.mp4') 'unchanged' -NoNewline
$before = (Get-FileHash (Join-Path $old 'keep.mp4')).Hash
Expand-Archive -LiteralPath $archives[0].FullName -DestinationPath $appDir
$exe = Join-Path $appDir 'SixStack Pilot.exe'
if(-not (Test-Path -PathType Leaf -LiteralPath $exe)) { throw 'Pilot executable missing from ZIP.' }
$start = [Diagnostics.ProcessStartInfo]::new($exe); $start.UseShellExecute = $false
$start.Environment['APPDATA']=$roaming; $start.Environment['LOCALAPPDATA']=$local
$p = [Diagnostics.Process]::Start($start)
try {
  $pilot = Join-Path $local 'SixStack-Private-Pilot-v1'; $settings = Join-Path $pilot 'Library/settings.json'
  $ready = $false
  for ($i=0; $i -lt 60; $i++) {
    $p.Refresh(); if ($p.HasExited) { throw "Pilot exited before startup: $($p.ExitCode)" }
    if ($p.MainWindowHandle -ne 0 -and $p.MainWindowTitle -eq 'SixStack Pilot' -and (Test-Path -LiteralPath $settings)) { $ready=$true; break }
    Start-Sleep -Milliseconds 500
  }
  if(-not $ready) {throw 'Extracted normal-mode pilot did not open its window and settings.'}
  $s = Get-Content -LiteralPath $settings -Raw | ConvertFrom-Json
  if($s.rootFolder -ne (Join-Path $pilot 'Library') -or $s.limitAutoClips -or $s.recordMic -or $s.manualClipHotkey -or $s.gameAudio -ne 'game-only' -or $s.aiProvider -ne 'none') { throw 'Unexpected profile or capture defaults.' }
  if(@(Get-ChildItem -LiteralPath (Join-Path $pilot 'Library/clips')).Count -ne 0){throw 'Fresh pilot did not start with an empty library.'}
  # The app checks for updates 15s after start in stable builds; stay open beyond that boundary.
  Start-Sleep -Seconds 17
  if(-not $p.CloseMainWindow() -or -not $p.WaitForExit(20000) -or $p.ExitCode -ne 0) {throw 'Could not close the pilot cleanly.'}
  if((Get-FileHash (Join-Path $old 'keep.mp4')).Hash -ne $before -or @(Get-ChildItem -LiteralPath $old).Count -ne 1 -or @(Get-ChildItem -LiteralPath $stableProfile).Count -ne 1){throw 'Regular library or profile changed.'}
  Write-Output 'PRIVATE_PILOT_WINDOWS_ARCHIVE_WINDOW_OK (no physical capture tested)'
} finally {
  if(-not $p.HasExited){ $p.Kill($true); $p.WaitForExit() }; $p.Dispose()
}
