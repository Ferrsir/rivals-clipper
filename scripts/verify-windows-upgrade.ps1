# Exact published old installer -> higher-version candidate -> normal GUI relaunch.
# This exercises manual NSIS upgrade, not the automatic updater's native dispatch.
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
if ($env:GITHUB_ACTIONS -ne 'true' -or $env:RUNNER_OS -ne 'Windows' -or
    $env:RUNNER_ENVIRONMENT -ne 'github-hosted' -or $env:GITHUB_EVENT_NAME -ne 'pull_request' -or
    $env:GITHUB_REPOSITORY -ne 'Ferrsir/rivals-clipper') { throw 'Disposable hosted Windows PR runner required.' }
$version = '0.5.2-rc.1'
$root = Join-Path $env:RUNNER_TEMP ('rc-upgrade-' + [guid]::NewGuid().ToString('N'))
$install = Join-Path $root 'installed'
$library = Join-Path $root 'library'
$testProfile = Join-Path $root 'profile'
$old = Join-Path $root 'published-0.5.1.exe'
$new = (Resolve-Path "release/RivalsClipper-Setup-$version.exe").Path
$exe = Join-Path $install 'Rivals Clipper.exe'
$asar = Join-Path $install 'resources/app.asar'
$probe = Join-Path $PSScriptRoot 'verify-windows-upgrade.cjs'
$receipt = Join-Path $env:RUNNER_TEMP 'upgrade-receipt.json'
New-Item -Type Directory -Path $root | Out-Null
if ($root.Contains(' ')) { throw 'NSIS /D test requires a space-free scratch root.' }
$oldSha = '70a389e0a60b9c51aa9e7e28321f46dbf64b8529e44c7c2687bcc38f541fe9c7'
$oldUrl = 'https://github.com/Ferrsir/rivals-clipper/releases/download/v0.5.1/RivalsClipper-Setup-0.5.1.exe'
Invoke-WebRequest -Uri $oldUrl -OutFile $old -TimeoutSec 180
if ((Get-Item -LiteralPath $old).Length -ne 201551122 -or
    (Get-FileHash -LiteralPath $old -Algorithm SHA256).Hash.ToLowerInvariant() -ne $oldSha) { throw 'Pinned v0.5.1 bytes mismatch.' }
$newSha = (Get-FileHash -LiteralPath $new -Algorithm SHA256).Hash.ToLowerInvariant()
function Install([string] $setup) {
  $p = Start-Process -FilePath $setup -ArgumentList @('/S',"/D=$install") -PassThru
  if (!$p.WaitForExit(180000)) { $p.Kill($true); throw 'NSIS install timed out.' }
  if ($p.ExitCode -ne 0 -or !(Test-Path -LiteralPath $asar)) { throw "NSIS failed: $($p.ExitCode)" }
}
function Probe([string] $expected, [string] $mode = 'verify') {
  $env:ELECTRON_RUN_AS_NODE = '1'; $env:RC_HOSTED_UPGRADE = '1'
  try {
    # Electron is a GUI-subsystem exe: piping forces PowerShell to wait for it and
    # record its exit code; the sentinel fails closed if no code is recorded.
    $global:LASTEXITCODE = -1
    & $exe $probe $asar $library $testProfile $expected $mode | Out-Host
    if ($global:LASTEXITCODE -ne 0) { throw "Installed runtime fixture failed: $global:LASTEXITCODE" }
  } finally {
    Remove-Item Env:ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue
    Remove-Item Env:RC_HOSTED_UPGRADE -ErrorAction SilentlyContinue
  }
}
function Launch-And-Close([string] $title) {
  # Firewall isolates the real executable from the release feed during startup.
  $ruleName = 'RC-ephemeral-' + [guid]::NewGuid().ToString('N')
  New-NetFirewallRule -Name $ruleName -DisplayName $ruleName -Direction Outbound -Program $exe -Action Block -Enabled True | Out-Null
  $start = [Diagnostics.ProcessStartInfo]::new($exe)
  $start.UseShellExecute = $false
  $start.ArgumentList.Add("--user-data-dir=$testProfile")
  $start.Environment['APPDATA'] = Join-Path $root 'roaming'
  $start.Environment['LOCALAPPDATA'] = Join-Path $root 'local'
  $p = [Diagnostics.Process]::Start($start)
  try {
    $ready = $false
    for ($i=0; $i -lt 60; $i++) {
      $p.Refresh()
      if ($p.HasExited) { throw "App exited before opening: $($p.ExitCode)" }
      if ($p.MainWindowHandle -ne 0 -and $p.MainWindowTitle -eq $title) { $ready = $true; break }
      Start-Sleep -Milliseconds 500
    }
    if (!$ready) { throw 'Installed app did not open its normal window.' }
    Start-Sleep -Seconds 17
    if (!$p.CloseMainWindow() -or !$p.WaitForExit(30000) -or $p.ExitCode -ne 0) { throw 'Normal app did not close cleanly.' }
  } finally {
    if (!$p.HasExited) { $p.Kill($true); $p.WaitForExit() }
    $p.Dispose()
    Remove-NetFirewallRule -Name $ruleName
  }
}
Install $old
Probe '0.5.1' 'seed'
# The installed binary is still the old release. Exercise the candidate encoder here.
$candidateNative = (Resolve-Path 'release/win-unpacked/resources/native').Path
$ffmpeg = Join-Path $candidateNative 'ffmpeg.exe'
$media = Join-Path $library 'clips/synthetic.mp4'
& $ffmpeg -nostdin -v error -f lavfi -i 'color=c=blue:s=160x90:r=24:d=1' -f lavfi -i 'sine=f=880:d=1' -c:v h264_mf -hw_encoding 0 -b:v 500k -pix_fmt nv12 -c:a aac -shortest $media
if ($LASTEXITCODE -ne 0) { throw 'Synthetic media creation failed.' }
Probe '0.5.1'
# The published 0.5.1 window is still titled 'Rivals Clipper'; the candidate is 'SixStack'.
Launch-And-Close 'Rivals Clipper'
$files = @('settings.json','clips/synthetic.mp4','clips/synthetic.json','studio/keep.json')
$before = @{}
foreach ($f in $files) { $before[$f] = (Get-FileHash -LiteralPath (Join-Path $library $f)).Hash }
$pointerBefore = (Get-FileHash -LiteralPath (Join-Path $testProfile 'library-root.txt')).Hash
$oldAsar = (Get-FileHash -LiteralPath $asar).Hash
Install $new
foreach ($tool in @('ffmpeg.exe', 'ffprobe.exe')) {
  $expected = (Get-FileHash -LiteralPath (Join-Path $candidateNative $tool)).Hash
  if ((Get-FileHash -LiteralPath (Join-Path $install "resources/native/$tool")).Hash -ne $expected) {
    throw "Upgrade did not install the verified $tool."
  }
}
$ffmpeg = Join-Path $install 'resources/native/ffmpeg.exe'
if ((Get-FileHash -LiteralPath $asar).Hash -eq $oldAsar) { throw 'Upgrade did not replace app.asar.' }
Probe $version
Launch-And-Close 'SixStack'
Probe $version
foreach ($f in $files) {
  if ((Get-FileHash -LiteralPath (Join-Path $library $f)).Hash -ne $before[$f]) { throw "Upgrade modified $f" }
}
if ((Get-FileHash -LiteralPath (Join-Path $testProfile 'library-root.txt')).Hash -ne $pointerBefore) { throw 'Profile pointer changed.' }
& $ffmpeg -nostdin -v error -i $media -map 0:v:0 -map 0:a:0 -f null NUL
if ($LASTEXITCODE -ne 0) { throw 'Preserved media failed decode.' }
@{ source=$env:GITHUB_SHA; from='0.5.1'; to=$version; old_sha256=$oldSha; candidate_sha256=$newSha;
   normal_windows_opened=2; preserved=$files; result='pass'; scope='manual NSIS upgrade; synthetic local data; no automatic updater or gameplay acceptance' } |
  ConvertTo-Json -Depth 4 | Set-Content -LiteralPath $receipt -Encoding utf8
Write-Output 'PASS: exact v0.5.1 -> 0.5.2-rc.1 manual NSIS upgrade; normal GUI relaunch; settings/media/sidecar/Studio fixture/profile preserved.'
