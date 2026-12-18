# Follow the Windows upgrade proof's bounded NSIS and GUI checks, using the real
# default install and profile paths on a fresh disposable account.
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
if (!$IsWindows -or $env:GITHUB_ACTIONS -ne 'true' -or $env:RUNNER_OS -ne 'Windows' -or
    $env:BETA_RUNNER_ENVIRONMENT -ne 'github-hosted' -or $env:GITHUB_EVENT_NAME -ne 'workflow_dispatch' -or
    $env:GITHUB_REPOSITORY -ne 'Ferrsir/rivals-clipper' -or $env:GITHUB_RUN_NUMBER -notmatch '^\d+$') {
  throw 'Only run on the disposable hosted Windows private beta runner.'
}
$version = "0.5.2-beta.$env:GITHUB_RUN_NUMBER"
$name = "RivalsClipperBeta-Setup-$version.exe"
$setup = (Resolve-Path -LiteralPath "release/$name").Path
$install = Join-Path $env:LOCALAPPDATA 'Programs\Rivals Clipper Beta'
$exe = Join-Path $install 'Rivals Clipper Beta.exe'
$videos = [Environment]::GetFolderPath('MyVideos', 'Create')
$betaProfile = Join-Path $env:APPDATA 'RivalsClipperBeta'
$betaLibrary = Join-Path $videos 'RivalsClipperBeta'
$stableProfile = Join-Path $env:APPDATA 'Rivals Clipper'
$stableLibrary = Join-Path $videos 'RivalsClips'
$shortcuts = @([Environment]::GetFolderPath('DesktopDirectory'), [Environment]::GetFolderPath('Programs'))
# electron-builder NSIS UUIDv5 for com.ferris.rivalsclipper.beta
$registration = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\f4d829df-c65e-5f4f-a981-0715e3b7b68d'

function Get-Sha256([string] $file) {
  (Get-FileHash -Algorithm SHA256 -LiteralPath $file).Hash.ToLowerInvariant()
}

function Assert-StableUntouched {
  if (Test-Path -LiteralPath (Join-Path $env:LOCALAPPDATA 'Programs\Rivals Clipper')) {
    throw 'Unexpected stable installation.'
  }
  foreach ($file in $stableFiles.Keys) {
    $items = @(Get-ChildItem -Force -LiteralPath (Split-Path $file))
    if ($items.Count -ne 1 -or (Get-Sha256 $file) -ne $stableFiles[$file]) {
      throw 'Beta touched the synthetic stable profile or library.'
    }
  }
  foreach ($dir in $shortcuts) {
    if (Test-Path -LiteralPath (Join-Path $dir 'SixStack.lnk')) { throw 'Stable shortcut created.' }
  }
}

function Test-BetaLaunch([string] $library) {
  $p = Start-Process -FilePath $exe -PassThru
  try {
    for ($i = 0; $i -lt 60; $i++) {
      $p.Refresh()
      if ($p.HasExited) { throw "Beta exited before opening: $($p.ExitCode)" }
      if ($p.MainWindowHandle -ne 0 -and $p.MainWindowTitle -ceq 'SixStack') { break }
      Start-Sleep -Milliseconds 500
    }
    if ($i -eq 60) { throw 'Installed beta did not open its normal window.' }
    Start-Sleep -Seconds 17
    $p.Refresh()
    if ($p.HasExited -or $p.MainWindowTitle -cne 'SixStack' -or !$p.Responding -or
        !$p.CloseMainWindow() -or !$p.WaitForExit(30000) -or $p.ExitCode -ne 0) {
      throw 'Beta window did not stay responsive and close cleanly.'
    }
  } finally {
    if (!$p.HasExited) { $p.Kill($true); $p.WaitForExit() }
    $p.Dispose()
  }
  $settings = Get-Content -LiteralPath (Join-Path $library 'settings.json') -Raw | ConvertFrom-Json
  if ($settings.rootFolder -ne $library -or $settings.recordMic -ne $false -or $settings.useMicInReelsByDefault -ne $false) {
    throw 'Unexpected beta library or microphone defaults.'
  }
  Assert-StableUntouched
}

foreach ($path in @($install, $registration, $betaProfile, $betaLibrary, $stableProfile, $stableLibrary)) {
  if (Test-Path -LiteralPath $path) { throw 'Expected a clean disposable account.' }
}
$stableFiles = @{}
New-Item -ItemType Directory -Path $stableProfile, $stableLibrary | Out-Null
$pointer = Join-Path $stableProfile 'library-root.txt'
$marker = Join-Path $stableLibrary 'keep.txt'
Set-Content -LiteralPath $pointer -Value $stableLibrary -NoNewline
Set-Content -LiteralPath $marker -Value 'synthetic stable library'
$stableFiles[$pointer] = Get-Sha256 $pointer
$stableFiles[$marker] = Get-Sha256 $marker
Assert-StableUntouched

$sha = Get-Sha256 $setup
$p = Start-Process -FilePath $setup -ArgumentList '/S','/currentuser' -PassThru
if (!$p.WaitForExit(180000)) { $p.Kill($true); throw 'NSIS install timed out.' }
if ($p.ExitCode -ne 0) { throw "NSIS failed: $($p.ExitCode)" }
$entry = Get-ItemProperty -LiteralPath $registration
if ($entry.DisplayName -cne 'SixStack Beta' -or $entry.DisplayVersion -cne $version -or
    (Get-Item -LiteralPath $exe).VersionInfo.ProductName -cne 'Rivals Clipper Beta') {
  throw 'Incorrect beta registration or product identity.'
}
$shell = New-Object -ComObject WScript.Shell
foreach ($dir in $shortcuts) {
  $link = $shell.CreateShortcut((Join-Path $dir 'SixStack Beta.lnk'))
  if ($link.TargetPath -ne $exe) { throw 'Beta shortcut missing or targeting the wrong executable.' }
}
foreach ($file in @('Rivals Clipper Beta.exe', 'resources/app.asar', 'resources/native/ffmpeg.exe', 'resources/native/ffprobe.exe')) {
  if ((Get-Sha256 (Join-Path $install $file)) -ne (Get-Sha256 (Join-Path 'release/win-unpacked' $file))) {
    throw "Installed $file differs from the verified package."
  }
}
node "$PSScriptRoot/verify-beta-resources.cjs" $setup $exe $version
if ($LASTEXITCODE -ne 0) { throw 'Beta resource verification failed.' }
Assert-StableUntouched

$rule = 'Beta-ephemeral-' + [guid]::NewGuid().ToString('N')
New-NetFirewallRule -Name $rule -DisplayName $rule -Direction Outbound -Program $exe -Action Block -Enabled True | Out-Null
try {
  Test-BetaLaunch $betaLibrary
  # Prove the real beta profile is used on relaunch without overriding userData.
  $secondLibrary = Join-Path $env:RUNNER_TEMP ('beta-library-' + [guid]::NewGuid().ToString('N'))
  Set-Content -LiteralPath (Join-Path $betaProfile 'library-root.txt') -Value $secondLibrary -NoNewline
  Test-BetaLaunch $secondLibrary
} finally {
  Remove-NetFirewallRule -Name $rule
}

if ((Get-Sha256 $setup) -ne $sha) { throw 'Installer changed during verification.' }
"$sha  $name" | Set-Content -LiteralPath release/SHA256SUMS.txt -Encoding ascii
@{ source=$env:GITHUB_SHA; run_url="$env:GITHUB_SERVER_URL/$env:GITHUB_REPOSITORY/actions/runs/$env:GITHUB_RUN_ID";
   version=$version; installer=$name; sha256=$sha; unsigned=$true;
   approved_icons=@('installer','installed exe'); normal_windows_opened_and_closed=2;
   isolated_profile_and_library=$true; stable_fixture_preserved=$true; result='pass' } |
  ConvertTo-Json | Set-Content -LiteralPath release/beta-receipt.json -Encoding utf8
Write-Output "PASS $name SHA256 $sha"
